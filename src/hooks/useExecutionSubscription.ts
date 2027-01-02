// ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
// ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========

import i18n from '@/i18n';
import { resolveAutomationHome } from '@/lib/automationHome';
import { notifyExecutionError } from '@/lib/notifyError';
import { queryClient, queryKeys } from '@/lib/queryClient';
import { isHomeOnAnotherComputer, useSpaceHomeStore } from '@/lib/spaceHome';
import { proxyFetchTriggerConfig } from '@/service/triggerApi';
import { ActivityType, useActivityLogStore } from '@/store/activityLogStore';
import { useAuthStore } from '@/store/authStore';
import { useTriggerStore } from '@/store/triggerStore';
import { ExecutionStatus, ExecutionType, TriggerType } from '@/types';
import { useCallback, useEffect, useRef } from 'react';
import { toast } from 'sonner';

// Ping interval: send ping every 2 minutes
const PING_INTERVAL = 60 * 2 * 1000;
// Pong timeout: if no pong received within 10 seconds after ping, reconnect.
// The server routes pong through the same session registry as execution
// events, while heartbeats bypass it, so only a pong proves delivery works.
const PONG_TIMEOUT = 10 * 1000;
// Application close code for a socket the server no longer routes to.
const NO_PONG_CLOSE_CODE = 4000;

interface ExecutionCreatedMessage {
  type: 'execution_created';
  execution_id: string;
  trigger_id: number;
  trigger_type: TriggerType;
  status: ExecutionStatus;
  execution_type: ExecutionType;
  input_data: any;
  user_id: number;
  project_id: string;
  timestamp: string;
  task_prompt?: string;
}

interface ExecutionUpdatedMessage {
  type: 'execution_updated';
  execution_id: string;
  trigger_id: number;
  status: ExecutionStatus;
  updated_fields: string[];
  user_id: number;
  project_id: string;
  timestamp: string;
  task_prompt?: string;
}

interface ProjectCreatedMessage {
  type: 'project_created';
  project_id: string;
  project_name: string;
  chat_history_id: number;
  trigger_name: string;
  user_id: string;
  created_at: string | null;
}

interface WebhookAuthenticatedMessage {
  type: 'trigger_activated';
  trigger_id: number;
  trigger_type: 'webhook' | 'schedule';
  user_id: string;
  project_id: string;
  webhook_uuid: string;
}

interface AckConfirmedMessage {
  type: 'ack_confirmed';
  execution_id: string;
  status: 'running';
}

interface ConnectedMessage {
  type: 'connected';
  session_id: string;
  timestamp: string;
}

interface HeartbeatMessage {
  type: 'heartbeat';
  timestamp: string;
}

interface ErrorMessage {
  type: 'error';
  message: string;
}

interface PongMessage {
  type: 'pong';
}

type WebSocketMessage =
  | ExecutionCreatedMessage
  | ExecutionUpdatedMessage
  | ProjectCreatedMessage
  | WebhookAuthenticatedMessage
  | AckConfirmedMessage
  | ConnectedMessage
  | HeartbeatMessage
  | ErrorMessage
  | PongMessage;

/**
 * Hook for subscribing to trigger execution events via WebSocket
 */
export function useExecutionSubscription(enabled: boolean = true) {
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const reconnectAttemptsRef = useRef(0);
  const pingIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const pongTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const debounceTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const lastCloseTimestampRef = useRef<number>(0);
  const authFailedRef = useRef<boolean>(false);
  const maxReconnectAttempts = 5;
  const debounceDelay = 5000; // 5 seconds debounce period
  const baseReconnectDelay = 1000;

  const { token } = useAuthStore();
  const { addLog } = useActivityLogStore();
  const {
    emitWebSocketEvent,
    triggers,
    setWsConnectionStatus,
    setLastPongTimestamp,
    setWsReconnectCallback,
    markWsSubscribed,
  } = useTriggerStore();

  // Store latest values in refs to avoid recreating connect function
  const triggersRef = useRef(triggers);
  const addLogRef = useRef(addLog);
  const emitWebSocketEventRef = useRef(emitWebSocketEvent);
  const setWsConnectionStatusRef = useRef(setWsConnectionStatus);
  const setLastPongTimestampRef = useRef(setLastPongTimestamp);
  const markWsSubscribedRef = useRef(markWsSubscribed);

  // Update refs on every render
  useEffect(() => {
    triggersRef.current = triggers;
    addLogRef.current = addLog;
    emitWebSocketEventRef.current = emitWebSocketEvent;
    setWsConnectionStatusRef.current = setWsConnectionStatus;
    setLastPongTimestampRef.current = setLastPongTimestamp;
    markWsSubscribedRef.current = markWsSubscribed;
  });

  // Helper to start ping interval
  const startPingInterval = useCallback((ws: WebSocket) => {
    // Clear any existing interval
    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
    }
    if (pongTimeoutRef.current) {
      clearTimeout(pongTimeoutRef.current);
    }

    pingIntervalRef.current = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ping' }));

        // Set timeout to wait for pong
        pongTimeoutRef.current = setTimeout(() => {
          console.warn(
            '[ExecutionSubscription] No pong received, reconnecting'
          );
          setWsConnectionStatusRef.current('unhealthy');
          if (ws.readyState === WebSocket.OPEN) {
            ws.close(NO_PONG_CLOSE_CODE, 'No pong');
          }
        }, PONG_TIMEOUT);
      }
    }, PING_INTERVAL);
  }, []);

  // Helper to stop ping interval
  const stopPingInterval = useCallback(() => {
    if (pingIntervalRef.current) {
      clearInterval(pingIntervalRef.current);
      pingIntervalRef.current = null;
    }
    if (pongTimeoutRef.current) {
      clearTimeout(pongTimeoutRef.current);
      pongTimeoutRef.current = null;
    }
  }, []);

  const connect = useCallback(() => {
    // Prevent duplicate connections - check all non-closed states
    if (
      wsRef.current &&
      (wsRef.current.readyState === WebSocket.CONNECTING ||
        wsRef.current.readyState === WebSocket.OPEN)
    ) {
      console.log(
        '[ExecutionSubscription] Connection already exists (state:',
        wsRef.current.readyState,
        '), skipping'
      );
      return;
    }

    if (!enabled || !token) {
      console.log(
        '[ExecutionSubscription] Skipping connection - enabled:',
        enabled,
        'hasToken:',
        !!token
      );
      setWsConnectionStatusRef.current('disconnected');
      return;
    }

    setWsConnectionStatusRef.current('connecting');

    try {
      const baseURL = import.meta.env.DEV
        ? import.meta.env.VITE_PROXY_URL
        : import.meta.env.VITE_BASE_URL;

      // Convert http/https to ws/wss
      const wsProtocol = baseURL.startsWith('https') ? 'wss' : 'ws';
      const wsURL = baseURL.replace(/^https?:\/\//, ''); // Remove protocol
      const fullURL = `${wsProtocol}://${wsURL}/api/v1/execution/subscribe`;

      console.log('[ExecutionSubscription] Connecting to:', fullURL);

      // A new id for every connection. The server cleans up a closed
      // connection by its id up to 30 s later; reusing the id would erase the
      // registration of the connection that replaced it.
      const sessionId = crypto.randomUUID();
      const ws = new WebSocket(fullURL);
      wsRef.current = ws;

      ws.onopen = () => {
        console.log('[ExecutionSubscription] WebSocket connected');
        reconnectAttemptsRef.current = 0;
        authFailedRef.current = false; // Reset auth failure flag on new connection

        // Clear any pending debounce timer since we're now connected
        if (debounceTimeoutRef.current) {
          clearTimeout(debounceTimeoutRef.current);
          debounceTimeoutRef.current = null;
        }

        // Send subscription message - server expects token WITHOUT "Bearer" prefix
        const subscribeMessage = {
          type: 'subscribe',
          session_id: sessionId,
          auth_token: token, // ⚠️ Remove "Bearer " prefix
        };

        ws.send(JSON.stringify(subscribeMessage));
        console.log('[ExecutionSubscription] Sent subscription message');

        // Start ping interval to check connection health
        startPingInterval(ws);
      };

      ws.onmessage = (event) => {
        try {
          const message: WebSocketMessage = JSON.parse(event.data);

          switch (message.type) {
            case 'connected':
              console.log(
                `[ExecutionSubscription] Connected with session: ${message.session_id}`
              );
              setWsConnectionStatusRef.current('connected');
              // Executions created while no socket was registered are only
              // found by asking the server again.
              markWsSubscribedRef.current();
              break;

            case 'execution_created': {
              // Use ref to access latest triggers without adding to dependencies
              const trigger = triggersRef.current.find(
                (t) => t.id === message.trigger_id
              );
              const triggerName =
                trigger?.name ||
                i18n.t('triggers.automation-fallback-name', {
                  id: message.trigger_id,
                });
              // Use task_prompt from server message (primary), fallback to local trigger data
              const taskPrompt =
                message.task_prompt || trigger?.task_prompt || '';

              console.log(
                `[ExecutionSubscription] Execution created: ${message.execution_id}`
              );

              const takeExecution = () => {
                // Send acknowledgment immediately
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(
                    JSON.stringify({
                      type: 'ack',
                      execution_id: message.execution_id,
                    })
                  );
                }

                addLogRef.current({
                  type: ActivityType.TriggerExecuted,
                  message: i18n.t('triggers.execution-log-started', {
                    defaultValue: '"{{name}}" execution started',
                    name: triggerName,
                  }),
                  triggerId: message.trigger_id,
                  triggerName: triggerName,
                  executionId: message.execution_id,
                });

                // Emit WebSocket event with full context for task execution
                // server provides task_prompt
                emitWebSocketEventRef.current({
                  triggerId: message.trigger_id,
                  triggerName: triggerName,
                  taskPrompt: taskPrompt,
                  executionId: message.execution_id,
                  timestamp: Date.now(),
                  // New fields for programmatic task execution
                  triggerType: message.trigger_type,
                  projectId: message.project_id, // Future: triggers will be associated with projects
                  spaceId: trigger?.space_id,
                  inputData: message.input_data || {},
                });
              };

              if (!useSpaceHomeStore.getState().device) {
                takeExecution();
                break;
              }
              // Every signed-in computer gets this message. An ack from one
              // that can't run the Task would hide that the right one is off.
              void resolveAutomationHome({
                triggerId: message.trigger_id,
                projectId: message.project_id,
                spaceId: trigger?.space_id,
              }).then((home) => {
                if (!isHomeOnAnotherComputer(home)) {
                  takeExecution();
                  return;
                }
                console.log(
                  `[ExecutionSubscription] Left execution ${message.execution_id} to the computer its Space is on`
                );
              });
              break;
            }

            case 'ack_confirmed':
              console.log(
                `[ExecutionSubscription] ACK confirmed for: ${message.execution_id}`
              );
              break;

            case 'execution_updated': {
              // Use ref to access latest triggers without adding to dependencies
              const trigger = triggersRef.current.find(
                (t) => t.id === message.trigger_id
              );
              const triggerName =
                trigger?.name ||
                i18n.t('triggers.automation-fallback-name', {
                  id: message.trigger_id,
                });

              console.log(
                `[ExecutionSubscription] Execution updated: ${message.execution_id} - ${message.status}`
              );

              if (message.status === 'completed') {
                addLogRef.current({
                  type: ActivityType.ExecutionSuccess,
                  message: i18n.t('triggers.execution-log-completed', {
                    defaultValue: '"{{name}}" execution completed',
                    name: triggerName,
                  }),
                  triggerId: message.trigger_id,
                  triggerName: triggerName,
                  executionId: message.execution_id,
                });
                toast.success(
                  i18n.t('triggers.execution-completed-toast', {
                    defaultValue: 'Execution completed: {{name}}',
                    name: triggerName,
                  })
                );
              } else if (message.status === 'failed') {
                addLogRef.current({
                  type: ActivityType.ExecutionFailed,
                  message: i18n.t('triggers.execution-log-failed', {
                    defaultValue: '"{{name}}" execution failed',
                    name: triggerName,
                  }),
                  triggerId: message.trigger_id,
                  triggerName: triggerName,
                  executionId: message.execution_id,
                });
                notifyExecutionError(
                  i18n.t('triggers.execution-failed-toast', {
                    defaultValue: 'Execution failed: {{name}}',
                    name: triggerName,
                  }),
                  undefined,
                  message.execution_id
                );
              }
              break;
            }

            case 'project_created':
              console.log(
                `[ExecutionSubscription] Project created: ${message.project_id} - ${message.project_name}`
              );
              break;

            case 'trigger_activated': {
              console.log(
                `[ExecutionSubscription] Trigger activated: ${message.trigger_id}`
              );

              // Invalidate trigger list cache to refresh triggers
              queryClient.invalidateQueries({
                queryKey: queryKeys.triggers.list(message.project_id),
              });

              // Also invalidate all trigger lists in case project_id is different
              queryClient.invalidateQueries({
                queryKey: queryKeys.triggers.all,
                predicate: (query) => query.queryKey[1] === 'list',
              });

              // Prefetch/refresh trigger type config for caching
              const triggerType = message.trigger_type as TriggerType;
              queryClient.prefetchQuery({
                queryKey: queryKeys.triggers.configs(triggerType),
                queryFn: () => proxyFetchTriggerConfig(triggerType),
                staleTime: 1000 * 60 * 10, // 10 minutes
              });

              toast.success(
                i18n.t('triggers.automation-verified', {
                  id: message.trigger_id,
                })
              );
              break;
            }

            case 'heartbeat':
              // The server sends heartbeats straight down this socket, so they
              // say nothing about routing; leave the pong check running.
              break;

            case 'pong':
              // Clear pong timeout - connection is healthy
              if (pongTimeoutRef.current) {
                clearTimeout(pongTimeoutRef.current);
                pongTimeoutRef.current = null;
              }
              setLastPongTimestampRef.current(Date.now());
              setWsConnectionStatusRef.current('connected');
              break;

            case 'error':
              console.error(
                '[ExecutionSubscription] Server error:',
                message.message
              );
              notifyExecutionError(
                i18n.t('triggers.listener-error', {
                  defaultValue: 'Listener error: {{message}}',
                  message: message.message,
                })
              );
              // Mark auth failure and close connection
              if (message.message?.toLowerCase().includes('authentication')) {
                authFailedRef.current = true;
                ws.close();
              }
              break;
          }
        } catch (error) {
          console.error(
            '[ExecutionSubscription] Failed to parse message:',
            error
          );
        }
      };

      ws.onerror = (error) => {
        console.error('[ExecutionSubscription] WebSocket error:', error);
        setWsConnectionStatusRef.current('unhealthy');
      };

      ws.onclose = (event) => {
        console.log(
          '[ExecutionSubscription] WebSocket closed:',
          event.code,
          event.reason
        );
        wsRef.current = null;
        stopPingInterval();
        setWsConnectionStatusRef.current('disconnected');

        // Don't reconnect on authentication failures
        if (
          event.code === 1008 ||
          event.reason?.toLowerCase().includes('auth') ||
          authFailedRef.current
        ) {
          console.error(
            '[ExecutionSubscription] Authentication failed - not reconnecting'
          );
          notifyExecutionError(
            i18n.t('triggers.listener-sign-in-failed', {
              defaultValue:
                "Couldn't sign in to the task listener. Try reconnecting.",
            })
          );
          authFailedRef.current = false; // Reset flag
          return;
        }

        // Clear any existing debounce timer
        if (debounceTimeoutRef.current) {
          clearTimeout(debounceTimeoutRef.current);
          debounceTimeoutRef.current = null;
        }

        // Clear any pending reconnect timer from previous debounce
        if (reconnectTimeoutRef.current) {
          clearTimeout(reconnectTimeoutRef.current);
          reconnectTimeoutRef.current = null;
        }

        // Debounced reconnection: wait for debounceDelay ms of inactivity before reconnecting
        const now = Date.now();
        lastCloseTimestampRef.current = now;

        console.log(
          `[ExecutionSubscription] Debouncing reconnection for ${debounceDelay}ms`
        );

        debounceTimeoutRef.current = setTimeout(() => {
          // Only reconnect if this is still the most recent close event
          if (lastCloseTimestampRef.current === now && enabled) {
            if (reconnectAttemptsRef.current < maxReconnectAttempts) {
              const delay =
                baseReconnectDelay * Math.pow(2, reconnectAttemptsRef.current);
              console.log(
                `[ExecutionSubscription] Reconnecting after debounce in ${delay}ms (attempt ${reconnectAttemptsRef.current + 1}/${maxReconnectAttempts})`
              );

              reconnectTimeoutRef.current = setTimeout(() => {
                reconnectAttemptsRef.current++;
                connect();
              }, delay);
            } else {
              console.error(
                '[ExecutionSubscription] Max reconnection attempts reached'
              );
              notifyExecutionError(
                i18n.t('triggers.listener-connection-lost', {
                  defaultValue:
                    'Lost connection to the task listener. Reconnecting…',
                })
              );
            }
          }
        }, debounceDelay);
      };
    } catch (error) {
      console.error(
        '[ExecutionSubscription] Failed to establish connection:',
        error
      );
      setWsConnectionStatusRef.current('disconnected');
    }
  }, [enabled, token, startPingInterval, stopPingInterval]); // Only depend on enabled and token - primitives that rarely change

  const disconnect = useCallback(() => {
    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }

    if (debounceTimeoutRef.current) {
      clearTimeout(debounceTimeoutRef.current);
      debounceTimeoutRef.current = null;
    }

    stopPingInterval();

    if (wsRef.current) {
      console.log('[ExecutionSubscription] Disconnecting...');
      wsRef.current.close(1000, 'Client disconnect'); // Normal closure
      wsRef.current = null;
    }

    reconnectAttemptsRef.current = 0; // Reset reconnect attempts
    setWsConnectionStatusRef.current('disconnected');
  }, [stopPingInterval]);

  useEffect(() => {
    // Always disconnect first to prevent duplicate connections
    disconnect();

    if (enabled && token) {
      // Small delay to ensure previous connection is fully closed
      const connectTimer = setTimeout(() => {
        connect();
      }, 100);

      return () => {
        clearTimeout(connectTimer);
        disconnect();
      };
    }

    return () => {
      disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, token]); // Only reconnect when enabled or token changes

  // Manual reconnect function that fully disconnects and reconnects
  const manualReconnect = useCallback(() => {
    console.log('[ExecutionSubscription] Manual reconnect triggered');
    disconnect();
    // Small delay to ensure clean disconnect
    setTimeout(() => {
      connect();
    }, 200);
  }, [disconnect, connect]);

  // Register reconnect callback in store
  useEffect(() => {
    setWsReconnectCallback(manualReconnect);
    return () => {
      setWsReconnectCallback(null);
    };
  }, [manualReconnect, setWsReconnectCallback]);

  return {
    isConnected: wsRef.current?.readyState === WebSocket.OPEN,
    disconnect,
    reconnect: manualReconnect,
  };
}
