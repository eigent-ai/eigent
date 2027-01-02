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

import larkIcon from '@/assets/icon/lark.png';
import slackIcon from '@/assets/icon/slack.svg';
import telegramIcon from '@/assets/icon/telegram.svg';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogContentSection,
  DialogFooter,
  DialogHeader,
} from '@/components/ui/dialog';
import { DsIcon } from '@/components/ui/ds-icon';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TooltipSimple } from '@/components/ui/tooltip';
import {
  useTriggerCacheInvalidation,
  useTriggerConfigQuery,
} from '@/hooks/queries/useTriggerQueries';
import useChatStoreAdapter from '@/hooks/useChatStoreAdapter';
import type { AutomationDraftV1 } from '@/lib/automationDraft';
import { confirmScheduleTimezone } from '@/lib/triggerScheduleCompatibility';
import {
  supportsWebhookSecret,
  webhookSecretChanges,
} from '@/lib/webhookSigningSecret';
import {
  proxyCreateTrigger,
  proxyCreateWebhookSecret,
  proxyDeleteTrigger,
  proxySaveAutomationSessionName,
  proxyUpdateTrigger,
} from '@/service/triggerApi';
import { ActivityType, useActivityLogStore } from '@/store/activityLogStore';
import { useSpaceStore } from '@/store/spaceStore';
import { useTriggerStore } from '@/store/triggerStore';
import {
  ListenerType,
  RequestType,
  Trigger,
  TriggerInput,
  TriggerStatus,
  TriggerType,
  WebhookSecret,
} from '@/types';
import { motion, useReducedMotion } from 'framer-motion';
import {
  AlarmClockIcon,
  AlertTriangle,
  CableIcon,
  CircleAlert,
  Copy,
  Plus,
  Slack,
  WebhookIcon,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { isOneTimeCron, parseCron } from './automationSchedule';
import DynamicTriggerConfig, {
  filterExcludedFields,
  getDefaultTriggerConfig,
  type TriggerConfigSchema,
  type ValidationError,
} from './DynamicTriggerConfig';
import { SchedulePicker, type ScheduleConfig } from './SchedulePicker';
import { TriggerTaskInput } from './TriggerTaskInput';
import { WebhookSigningSecret } from './WebhookSigningSecret';

/** Prefills a new schedule automation, e.g. from an example card. */
export type TriggerDraft = {
  name: string;
  taskPrompt: string;
  /** UTC cron, as the trigger API stores it. */
  cronExpression: string;
};

const DEFAULT_CRON = '0 0 * * *';

type TriggerDialogProps = {
  selectedTrigger: Trigger | null;
  draft?: TriggerDraft | null;
  onTriggerCreating?: (triggerData: TriggerInput) => void;
  onTriggerCreated?: (triggerData: Trigger) => void;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  initialTaskPrompt?: string;
  /** Captured source Session; the active Session may change while editing. */
  sourceProjectId?: string;
  initialDraft?: AutomationDraftV1 | null;
  onCloseAutoFocus?: React.ComponentProps<
    typeof DialogContent
  >['onCloseAutoFocus'];
};

export const TriggerDialog: React.FC<TriggerDialogProps> = ({
  selectedTrigger,
  draft = null,
  onTriggerCreating,
  onTriggerCreated,
  isOpen,
  onOpenChange,
  initialTaskPrompt = '',
  sourceProjectId,
  initialDraft,
  onCloseAutoFocus,
}) => {
  const { t } = useTranslation();
  const shouldReduceMotion = useReducedMotion();
  const { addTrigger, updateTrigger } = useTriggerStore();
  const { addLog } = useActivityLogStore();
  const { invalidateUserTriggerCount } = useTriggerCacheInvalidation();
  const automationSessionRef = useRef<string | null>(null);
  // The name that Session was created with, from the first attempt.
  const automationSessionDraftNameRef = useRef<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isWebhookSuccessOpen, setIsWebhookSuccessOpen] = useState(false);
  const [createdWebhookUrl, setCreatedWebhookUrl] = useState<string>('');
  const [createdWebhook, setCreatedWebhook] = useState<{
    trigger: Trigger;
    secret: WebhookSecret | null;
  } | null>(null);
  const [isSecretShown, setIsSecretShown] = useState(false);
  const [nameError, setNameError] = useState<string>('');
  const [taskPromptError, setTaskPromptError] = useState<string>('');
  const [formData, setFormData] = useState<TriggerInput>({
    name: selectedTrigger?.name || draft?.name || initialDraft?.name || '',
    description:
      selectedTrigger?.description || initialDraft?.description || '',
    trigger_type: selectedTrigger?.trigger_type || TriggerType.Schedule,
    custom_cron_expression:
      selectedTrigger?.custom_cron_expression ||
      draft?.cronExpression ||
      DEFAULT_CRON,
    listener_type: selectedTrigger?.listener_type || ListenerType.Workforce,
    webhook_method: selectedTrigger?.webhook_method || RequestType.POST,
    agent_model: selectedTrigger?.agent_model || '',
    task_prompt:
      selectedTrigger?.task_prompt ||
      draft?.taskPrompt ||
      initialDraft?.taskPrompt ||
      initialTaskPrompt ||
      '',
    max_executions_per_hour: selectedTrigger?.max_executions_per_hour,
    max_executions_per_day: selectedTrigger?.max_executions_per_day,
    webhook_url: selectedTrigger?.webhook_url,
  });
  const [triggerConfig, setTriggerConfig] = useState<Record<string, any>>(
    getDefaultTriggerConfig()
  );
  const [triggerConfigSchema, setTriggerConfigSchema] =
    useState<TriggerConfigSchema | null>(null);
  const [selectedApp, setSelectedApp] = useState<string>('');
  const [isConfigValid, setIsConfigValid] = useState<boolean>(true);
  const [configValidationErrors, setConfigValidationErrors] = useState<
    ValidationError[]
  >([]);
  const [isScheduleValid, setIsScheduleValid] = useState<boolean>(true);
  const [showScheduleErrors, setShowScheduleErrors] = useState<boolean>(false);
  const [scheduleConfig, setScheduleConfig] = useState<ScheduleConfig>({});
  const [activeTab, setActiveTab] = useState<'schedule' | 'app'>('schedule');
  const [taskDraftReviewed, setTaskDraftReviewed] = useState(false);
  const submitInFlightRef = useRef(false);
  const initializedForOpenRef = useRef(false);

  // Stable callback for validation changes to prevent infinite loops
  const handleValidationChange = useCallback(
    (isValid: boolean, errors: ValidationError[]) => {
      setIsConfigValid(isValid);
      setConfigValidationErrors(errors);
    },
    []
  );

  //Get projectStore for the active project's task
  const { projectStore } = useChatStoreAdapter();
  const removeProject = projectStore.removeProject;
  const activeSpaceId = useSpaceStore((state) => state.activeSpaceId);
  const activeProjectId = projectStore.activeProjectId;
  const targetProjectId = selectedTrigger
    ? activeProjectId
    : sourceProjectId || activeProjectId;
  const targetProjectMeta = useSpaceStore((state) =>
    targetProjectId ? state.getProjectMeta(targetProjectId) : null
  );

  // Fetch trigger config using query hook - only fetch when we have a valid app selected
  const shouldFetchConfig =
    isOpen && (activeTab === 'schedule' || selectedApp !== '');
  const { data: configData } = useTriggerConfigQuery(
    selectedTrigger?.trigger_type || formData.trigger_type,
    shouldFetchConfig
  );

  // Reset form when dialog opens
  useEffect(() => {
    if (!isOpen) {
      initializedForOpenRef.current = false;
      // Closing without a saved Automation leaves its Session empty.
      if (automationSessionRef.current) {
        removeProject(automationSessionRef.current);
        automationSessionRef.current = null;
      }
      automationSessionDraftNameRef.current = null;
      return;
    }
    if (initializedForOpenRef.current) return;
    initializedForOpenRef.current = true;
    if (isOpen) {
      automationSessionRef.current = null;
      automationSessionDraftNameRef.current = null;
      // Clear validation errors when dialog opens
      setNameError('');
      setTaskPromptError('');
      setShowScheduleErrors(false);
      setTaskDraftReviewed(false);
      setCreatedWebhook(null);
      setIsSecretShown(false);

      // If editing an existing trigger, populate the form with its data
      if (selectedTrigger) {
        setFormData({
          name: selectedTrigger.name || '',
          description: selectedTrigger.description || '',
          trigger_type: selectedTrigger.trigger_type || TriggerType.Schedule,
          custom_cron_expression:
            selectedTrigger.custom_cron_expression || '0 0 * * *',
          listener_type:
            selectedTrigger.listener_type || ListenerType.Workforce,
          webhook_method: selectedTrigger.webhook_method || RequestType.POST,
          agent_model: selectedTrigger.agent_model || '',
          task_prompt: selectedTrigger.task_prompt || '',
          max_executions_per_hour: selectedTrigger.max_executions_per_hour,
          max_executions_per_day: selectedTrigger.max_executions_per_day,
          webhook_url: selectedTrigger.webhook_url,
        });
        // Load existing trigger config if available
        if (selectedTrigger.config) {
          setTriggerConfig(selectedTrigger.config as Record<string, any>);
          // For schedule triggers, also set scheduleConfig
          if (selectedTrigger.trigger_type === TriggerType.Schedule) {
            setScheduleConfig(selectedTrigger.config as ScheduleConfig);
          }
        } else {
          setTriggerConfig(getDefaultTriggerConfig());
          setScheduleConfig({});
        }
        // Set selectedApp based on trigger type for app-based triggers
        if (selectedTrigger.trigger_type === TriggerType.Slack) {
          setSelectedApp('slack');
          setActiveTab('app');
        } else if (selectedTrigger.trigger_type === TriggerType.Webhook) {
          setSelectedApp('webhook');
          setActiveTab('app');
        } else {
          setSelectedApp('');
          setActiveTab('schedule');
        }
      } else {
        // Reset form for new trigger, prefilled from a draft or initialTaskPrompt
        setFormData({
          name: draft?.name || initialDraft?.name || '',
          description: initialDraft?.description || '',
          trigger_type: TriggerType.Schedule,
          custom_cron_expression: draft?.cronExpression || DEFAULT_CRON,
          listener_type: ListenerType.Workforce,
          webhook_method: RequestType.POST,
          agent_model: '',
          task_prompt:
            draft?.taskPrompt ||
            initialDraft?.taskPrompt ||
            initialTaskPrompt ||
            '',
          max_executions_per_hour: undefined,
          max_executions_per_day: undefined,
        });
        setTriggerConfig(getDefaultTriggerConfig());
        setScheduleConfig({});
        setTriggerConfigSchema(null);
        setSelectedApp('');
        setActiveTab('schedule');
      }
    }
  }, [
    isOpen,
    selectedTrigger,
    draft,
    initialTaskPrompt,
    initialDraft,
    removeProject,
  ]); // React to dialog state and trigger changes

  // Update schema when query data changes
  useEffect(() => {
    if (configData?.schema_) {
      setTriggerConfigSchema(configData.schema_);
    }
  }, [configData]);

  const handleClose = () => {
    onOpenChange(false);
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (submitInFlightRef.current) return;
    if (!selectedTrigger && sourceProjectId && !taskDraftReviewed) {
      toast.error(t('chat.automation-review-required'));
      return;
    }

    if (!formData.name.trim()) {
      setNameError(t('triggers.name-required'));
      return;
    }

    // Clear name error if validation passes
    setNameError('');
    if (!formData.task_prompt?.trim()) {
      setTaskPromptError(t('triggers.task-prompt-required'));
      toast.error(t('triggers.task-prompt-required'));
      return;
    }

    // Clear task prompt error if validation passes
    setTaskPromptError('');

    // Check schedule validation
    if (formData.trigger_type === TriggerType.Schedule && !isScheduleValid) {
      setShowScheduleErrors(true);
      toast.error(t('triggers.schedule-required-fields'));
      return;
    }

    // Check dynamic config validation for triggers with config (Slack, Webhook, etc.)
    const hasDynamicConfig =
      triggerConfigSchema &&
      Object.keys(triggerConfigSchema.properties || {}).length > 0;
    if (hasDynamicConfig && !isConfigValid) {
      const errorMessages = configValidationErrors
        .map((e) => e.message)
        .join(', ');
      toast.error(
        t('triggers.dynamic.validation-failed', { errors: errorMessages })
      );
      return;
    }

    // A stored schedule the editor cannot show is saved exactly as it was,
    // including whether it runs only once.
    const keepsStoredSchedule =
      !!selectedTrigger &&
      formData.custom_cron_expression ===
        selectedTrigger.custom_cron_expression &&
      parseCron(formData.custom_cron_expression) === null;
    const isSingleExecution =
      formData.trigger_type === TriggerType.Schedule &&
      (keepsStoredSchedule
        ? Boolean(selectedTrigger?.is_single_execution)
        : isOneTimeCron(formData.custom_cron_expression));

    submitInFlightRef.current = true;
    setIsLoading(true);
    onTriggerCreating?.(formData);

    try {
      // A source Session not yet indexed by its Space is opened from the
      // active Space, so it belongs there.
      const targetSpaceId = targetProjectMeta?.spaceId || activeSpaceId;
      if (!selectedTrigger && !targetSpaceId) {
        toast.error(t('triggers.project-id-required'));
        return;
      }

      let response: Trigger;
      let webhookSecret: WebhookSecret | null = null;

      if (selectedTrigger) {
        // Editing existing trigger
        const updateData: any = {
          name: formData.name,
          description: formData.description,
          custom_cron_expression: formData.custom_cron_expression,
          is_single_execution: isSingleExecution,
          listener_type: formData.listener_type,
          webhook_method: formData.webhook_method,
          agent_model: formData.agent_model,
          task_prompt: formData.task_prompt,
          max_executions_per_hour: formData.max_executions_per_hour,
          max_executions_per_day: formData.max_executions_per_day,
        };

        // Include config based on trigger type
        if (formData.trigger_type === TriggerType.Schedule) {
          // For schedule triggers, use scheduleConfig (expirationDate, date for one-time)
          if (Object.keys(scheduleConfig).length > 0) {
            updateData.config = scheduleConfig;
          }
        } else if (Object.keys(triggerConfig).length > 0) {
          // For other triggers (Slack, Webhook), use dynamic config
          updateData.config = filterExcludedFields(
            triggerConfig,
            triggerConfigSchema
          );
        }

        response = await proxyUpdateTrigger(selectedTrigger.id, updateData);
        const previous = selectedTrigger;
        response = await confirmScheduleTimezone(
          response,
          updateData,
          proxyUpdateTrigger,
          () =>
            proxyUpdateTrigger(previous.id, {
              custom_cron_expression: previous.custom_cron_expression,
              is_single_execution: previous.is_single_execution,
              config: previous.config ?? {},
            })
        );

        // Update trigger in store
        updateTrigger(selectedTrigger.id, response);

        // Add activity log
        addLog({
          type: ActivityType.TriggerUpdated,
          message: t('triggers.activity-updated', {
            name: response.name,
            defaultValue: 'Automation "{{name}}" updated',
          }),
          projectId: targetProjectId || undefined,
          triggerId: response.id,
          triggerName: response.name,
        });

        toast.success(t('triggers.updated-successfully'));
      } else {
        // Capture a dedicated Session once, including retries of this form.
        if (!automationSessionRef.current) {
          automationSessionRef.current = projectStore.createProject(
            formData.name,
            '',
            undefined,
            undefined,
            undefined,
            false,
            { spaceId: targetSpaceId || undefined }
          );
          automationSessionDraftNameRef.current = formData.name;
        }
        const createData: TriggerInput = {
          name: formData.name,
          description: formData.description,
          space_id: targetSpaceId || undefined,
          trigger_type: formData.trigger_type,
          custom_cron_expression: formData.custom_cron_expression,
          is_single_execution: isSingleExecution,
          listener_type: formData.listener_type,
          webhook_method: formData.webhook_method,
          agent_model: formData.agent_model,
          task_prompt: formData.task_prompt,
          max_executions_per_hour: formData.max_executions_per_hour,
          max_executions_per_day: formData.max_executions_per_day,
          project_id: automationSessionRef.current || undefined,
        };

        // Include config based on trigger type
        if (formData.trigger_type === TriggerType.Schedule) {
          // For schedule triggers, use scheduleConfig (expirationDate, date for one-time)
          if (Object.keys(scheduleConfig).length > 0) {
            createData.config = scheduleConfig;
          }
        } else if (Object.keys(triggerConfig).length > 0) {
          // For other triggers (Slack, Webhook), use dynamic config
          createData.config = filterExcludedFields(
            triggerConfig,
            triggerConfigSchema
          );
        }

        response = await proxyCreateTrigger(createData);
        const created = response;
        response = await confirmScheduleTimezone(
          created,
          createData,
          proxyUpdateTrigger,
          () => proxyDeleteTrigger(created.id)
        );
        const automationSessionId = automationSessionRef.current;
        const draftSessionName = automationSessionDraftNameRef.current;
        // The saved Automation owns its Session from here on.
        automationSessionRef.current = null;
        automationSessionDraftNameRef.current = null;
        const createdName = response.name?.trim() || createData.name;
        const draftSession = automationSessionId
          ? projectStore.getProjectById(automationSessionId)
          : null;
        // A retry after the name was edited creates the Automation under the
        // new name; the Session still has the failed attempt's name unless
        // someone renamed it since.
        if (
          automationSessionId &&
          draftSession &&
          draftSession.name === draftSessionName &&
          createdName &&
          createdName !== draftSession.name
        ) {
          projectStore.updateProject(automationSessionId, {
            name: createdName,
          });
        }
        const automationSessionName = automationSessionId
          ? projectStore.getProjectById(automationSessionId)?.name
          : undefined;
        if (automationSessionId && automationSessionName) {
          void proxySaveAutomationSessionName(
            automationSessionId,
            automationSessionName
          ).catch((error) => {
            console.warn('Failed to save the Automation Session name:', error);
          });
        }

        // Add trigger to store
        addTrigger(response);

        // Invalidate user trigger count cache
        invalidateUserTriggerCount();

        // Add activity log
        addLog({
          type: ActivityType.TriggerCreated,
          message: t('triggers.activity-created', {
            name: response.name,
            defaultValue: 'Automation "{{name}}" created',
          }),
          projectId: targetProjectId || undefined,
          triggerId: response.id,
          triggerName: response.name,
        });

        if (supportsWebhookSecret(response) && !response.has_webhook_secret) {
          try {
            webhookSecret = await proxyCreateWebhookSecret(response.id);
            const changes = webhookSecretChanges(webhookSecret);
            response = { ...response, ...changes };
            updateTrigger(response.id, changes);
          } catch (error) {
            // The Automation is saved; the next dialog offers to try again.
            console.warn('Failed to create the signing secret:', error);
          }
        }

        toast.success(t('triggers.created-successfully'));
      }

      // Call optional callback if provided
      onTriggerCreated?.(response);

      handleClose();

      // Display the webhook url in a success dialog (only for new webhooks)
      if (
        !selectedTrigger &&
        formData.trigger_type === TriggerType.Webhook &&
        response.webhook_url
      ) {
        setCreatedWebhookUrl(response.webhook_url);
        setCreatedWebhook({ trigger: response, secret: webhookSecret });
        setIsSecretShown(Boolean(webhookSecret));
        setIsWebhookSuccessOpen(true);
      }
    } catch (error) {
      console.error('Failed to create trigger:', error);
      toast.error(t('triggers.failed-to-create'));
    } finally {
      submitInFlightRef.current = false;
      setIsLoading(false);
    }
  };

  const handleWebhookSuccessOpenChange = (open: boolean) => {
    setIsWebhookSuccessOpen(open);
    if (!open) setCreatedWebhook(null);
  };

  // A new secret is shown only once; don't lose it to a stray click.
  const keepOpenWhileSecretShown = (event: Event) => {
    if (isSecretShown) event.preventDefault();
  };

  const handleCopyWebhookUrl = async () => {
    try {
      await navigator.clipboard.writeText(
        `${import.meta.env.VITE_PROXY_URL}/api${formData.webhook_url || createdWebhookUrl}`
      );
      toast.success(t('triggers.webhook-url-copied'));
    } catch (_err) {
      toast.error(t('triggers.failed-to-copy'));
    }
  };

  const renderCreateContent = () => {
    const needsAuth =
      selectedTrigger?.status === TriggerStatus.PendingAuth &&
      selectedTrigger?.config?.authentication_required;

    return (
      <div className="flex w-full flex-col gap-6">
        {!selectedTrigger && sourceProjectId && (
          <div className="flex flex-col gap-2 rounded-xl border border-x border-y border-ds-hairline-subtle-default bg-ds-neutral-subtle-default p-3 text-ds-text-base text-ds-ink-default-default">
            <p className="m-0 font-medium">
              {t('chat.automation-source-session', {
                name: targetProjectMeta?.name || sourceProjectId,
              })}
            </p>
            {initialDraft?.schedule?.text && (
              <p className="m-0">{initialDraft.schedule.text}</p>
            )}
            {(initialDraft?.requiredInputs.length || 0) > 0 && (
              <ul className="m-0 list-disc pl-5">
                {initialDraft?.requiredInputs.map((input) => (
                  <li key={input.name}>
                    {input.name}: {input.description}
                  </li>
                ))}
              </ul>
            )}
            {(initialDraft?.unresolved.length || 0) > 0 && (
              <ul className="m-0 list-disc pl-5">
                {initialDraft?.unresolved.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            )}
            <p className="m-0 text-ds-ink-muted-default">
              {t('chat.automation-schedule-review-hint')}
            </p>
          </div>
        )}
        {/* Trigger Name */}
        <Input
          id="name"
          value={formData.name}
          required
          state={nameError ? 'error' : 'default'}
          note={nameError || undefined}
          onChange={(e) => {
            setFormData({ ...formData, name: e.target.value });
            // Clear error when user starts typing
            if (nameError) {
              setNameError('');
            }
          }}
          maxLength={100}
          title={t('triggers.name')}
          placeholder={t('triggers.name-placeholder')}
        />

        {/* Task Prompt - moved from step 2 */}
        <TriggerTaskInput
          value={formData.task_prompt || ''}
          onChange={(value) => {
            setFormData({ ...formData, task_prompt: value });
            // Clear error when user starts typing
            if (taskPromptError) {
              setTaskPromptError('');
            }
          }}
          state={taskPromptError ? 'error' : 'default'}
          note={taskPromptError || undefined}
        />

        {/* Trigger Type */}
        <div className="space-y-3">
          <Label className="font-bold">{t('triggers.trigger-type')}</Label>
          <Tabs
            value={activeTab}
            onValueChange={(value) => {
              const newTab = value as 'schedule' | 'app';
              setActiveTab(newTab);
              if (newTab === 'schedule') {
                setFormData({
                  ...formData,
                  trigger_type: TriggerType.Schedule,
                });
                setSelectedApp('');
                // Reset config when switching to schedule tab
                setTriggerConfig(getDefaultTriggerConfig());
                setTriggerConfigSchema(null);
              }
              // Don't change trigger_type when switching to app tab
              // The actual type will be set when user selects an app
            }}
            className="w-full rounded-2xl bg-ds-neutral-muted-default"
          >
            <TabsList appearance="default" className="w-full">
              <TabsTrigger
                value="schedule"
                className="flex-1 gap-2 text-ds-text-base"
                disabled={!!selectedTrigger}
              >
                <DsIcon icon={AlarmClockIcon} />
                {t('triggers.schedule-trigger')}
              </TabsTrigger>
              <TabsTrigger
                value="app"
                className="flex-1 gap-2 text-ds-text-base"
                disabled={!!selectedTrigger}
              >
                <DsIcon icon={CableIcon} />
                {t('triggers.app-trigger')}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="schedule" className="px-6 py-4">
              <SchedulePicker
                timezone={
                  selectedTrigger
                    ? selectedTrigger.config?.timezone
                    : configData?.schema_?.properties?.timezone
                      ? Intl.DateTimeFormat().resolvedOptions().timeZone
                      : undefined
                }
                isEditing={!!selectedTrigger}
                useDefaultTime={!selectedTrigger && !draft}
                value={formData.custom_cron_expression || DEFAULT_CRON}
                onChange={(cron) =>
                  setFormData({ ...formData, custom_cron_expression: cron })
                }
                onConfigChange={setScheduleConfig}
                onValidationChange={setIsScheduleValid}
                showErrors={showScheduleErrors}
                initialConfig={
                  selectedTrigger?.config as ScheduleConfig | undefined
                }
              />
            </TabsContent>
            <TabsContent value="app" className="px-6 py-4">
              {!selectedApp ? (
                <div className="space-y-4">
                  <Label className="font-bold">
                    {t('triggers.select-app')}
                  </Label>
                  <div className="grid grid-cols-2 gap-3">
                    <Card
                      className="relative flex h-24 cursor-pointer flex-col items-center justify-center gap-2 border-ds-hairline-subtle-default bg-ds-neutral-subtle-default transition-colors hover:border-ds-hairline-default-default"
                      onClick={() => {
                        setSelectedApp('slack');
                        setFormData({
                          ...formData,
                          trigger_type: TriggerType.Slack,
                        });
                        // Reset config when switching to Slack
                        setTriggerConfig(getDefaultTriggerConfig());
                        setTriggerConfigSchema(null);
                      }}
                    >
                      <img src={slackIcon} alt="Slack" className="h-8 w-8" />
                      <span className="text-ds-text-body-large font-semibold text-ds-ink-default-default">
                        Slack
                      </span>
                    </Card>
                    <Card
                      className="relative flex h-24 cursor-pointer flex-col items-center justify-center gap-2 border-ds-hairline-subtle-default bg-ds-neutral-subtle-default transition-colors hover:border-ds-hairline-default-default"
                      onClick={() => {
                        setSelectedApp('webhook');
                        setFormData({
                          ...formData,
                          trigger_type: TriggerType.Webhook,
                        });
                        // Reset config when switching to Webhook
                        setTriggerConfig(getDefaultTriggerConfig());
                        setTriggerConfigSchema(null);
                      }}
                    >
                      <DsIcon icon={WebhookIcon} />
                      <span className="text-ds-text-body-large font-semibold text-ds-ink-default-default">
                        Webhook
                      </span>
                    </Card>
                    <Card className="relative flex h-24 cursor-not-allowed flex-col items-center justify-center gap-2 border-ds-hairline-subtle-default bg-ds-neutral-subtle-default opacity-50 transition-colors hover:border-ds-hairline-default-default">
                      <Badge
                        variant="secondary"
                        className="absolute top-2 right-2 text-xs"
                      >
                        {t('layout.coming-soon-label', {
                          defaultValue: 'Coming soon',
                        })}
                      </Badge>
                      <img src={larkIcon} alt="Lark" className="h-8 w-8" />
                      <span className="text-ds-text-body-large font-semibold text-ds-ink-default-default">
                        Lark
                      </span>
                    </Card>
                    <Card className="relative flex h-24 cursor-not-allowed flex-col items-center justify-center gap-2 border-ds-hairline-subtle-default bg-ds-neutral-subtle-default opacity-50 transition-colors hover:border-ds-hairline-default-default">
                      <Badge
                        variant="secondary"
                        className="absolute top-2 right-2 text-xs"
                      >
                        {t('layout.coming-soon-label', {
                          defaultValue: 'Coming soon',
                        })}
                      </Badge>
                      <img
                        src={telegramIcon}
                        alt="Telegram"
                        className="h-8 w-8"
                      />
                      <span className="text-ds-text-body-large font-semibold text-ds-ink-default-default">
                        Telegram
                      </span>
                    </Card>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="mb-4 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      {selectedApp === 'slack' && <DsIcon icon={Slack} />}
                      {selectedApp === 'webhook' && (
                        <DsIcon icon={WebhookIcon} />
                      )}
                      <Label className="font-bold">
                        {selectedApp.charAt(0).toUpperCase() +
                          selectedApp.slice(1)}{' '}
                        Configuration
                      </Label>
                    </div>
                    {!selectedTrigger && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setSelectedApp('');
                          // Reset config when going back to app selection
                          setTriggerConfig(getDefaultTriggerConfig());
                          setTriggerConfigSchema(null);
                        }}
                      >
                        {t('triggers.change-app')}
                      </Button>
                    )}
                  </div>
                  {!selectedTrigger || !formData.webhook_url ? (
                    <div className="rounded-lg bg-ds-neutral-default-default p-3 text-sm text-ds-ink-muted-default">
                      {t('triggers.webhook-url-after-creation')}
                    </div>
                  ) : (
                    <div
                      className={`flex flex-row items-center justify-start gap-4 rounded-xl bg-ds-neutral-subtle-default p-4 ${needsAuth ? 'border border-x border-y border-yellow-500' : ''}`}
                    >
                      <div className="flex w-full items-center gap-2 font-mono text-sm break-all text-ds-ink-default-default">
                        {needsAuth && (
                          <TooltipSimple
                            content={t('triggers.verification-required')}
                          >
                            <DsIcon
                              icon={AlertTriangle}
                              className="shrink-0 text-yellow-600"
                            />
                          </TooltipSimple>
                        )}
                        {`${import.meta.env.VITE_PROXY_URL}/api${formData.webhook_url || createdWebhookUrl}`}
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={handleCopyWebhookUrl}
                      >
                        <DsIcon icon={Copy} />
                        {t('triggers.copy')}
                      </Button>
                    </div>
                  )}
                  {selectedApp === 'slack' && (
                    <DynamicTriggerConfig
                      triggerType={TriggerType.Slack}
                      value={triggerConfig}
                      onChange={setTriggerConfig}
                      disabled={isLoading}
                      onValidationChange={handleValidationChange}
                    />
                  )}
                  {selectedApp === 'webhook' && (
                    <div className="space-y-4">
                      {selectedTrigger && (
                        <WebhookSigningSecret
                          trigger={selectedTrigger}
                          onSecretShown={() => setIsSecretShown(true)}
                        />
                      )}
                      <div className="space-y-2">
                        <Label className="font-bold">
                          {t('triggers.webhook-method')}
                        </Label>
                        <Select
                          value={formData.webhook_method || RequestType.POST}
                          onValueChange={(value) =>
                            setFormData({
                              ...formData,
                              webhook_method: value as RequestType,
                            })
                          }
                        >
                          <SelectTrigger>
                            <SelectValue
                              placeholder={t('triggers.select-method', {
                                defaultValue: 'Select method',
                              })}
                            />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={RequestType.GET}>GET</SelectItem>
                            <SelectItem value={RequestType.POST}>
                              POST
                            </SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                      <Accordion type="single" collapsible className="w-full">
                        <AccordionItem
                          value="extra-settings"
                          className="border-none"
                        >
                          <AccordionTrigger className="bg-transparent py-2 hover:no-underline">
                            <span className="text-sm font-bold text-ds-ink-default-default">
                              {t('triggers.extra-settings')}
                            </span>
                          </AccordionTrigger>
                          <AccordionContent>
                            <div className="flex flex-col gap-4 rounded-xl bg-ds-neutral-strong-default p-4 pt-2">
                              <DynamicTriggerConfig
                                triggerType={TriggerType.Webhook}
                                value={triggerConfig}
                                onChange={setTriggerConfig}
                                disabled={isLoading}
                                showSectionTitles={false}
                              />
                            </div>
                          </AccordionContent>
                        </AccordionItem>
                      </Accordion>
                    </div>
                  )}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </div>

        {!selectedTrigger && sourceProjectId && (
          <div className="flex items-start gap-2">
            <Checkbox
              id="task-automation-reviewed"
              checked={taskDraftReviewed}
              onCheckedChange={(checked) =>
                setTaskDraftReviewed(checked === true)
              }
            />
            <Label htmlFor="task-automation-reviewed">
              {t('chat.automation-review-confirm')}
            </Label>
          </div>
        )}

        {/* Execution Settings - Accordion */}
        {formData?.trigger_type !== TriggerType.Schedule && (
          <Accordion type="single" collapsible className="w-full">
            <AccordionItem value="execution-settings" className="border-none">
              <AccordionTrigger className="bg-transparent py-2 hover:no-underline">
                <span className="text-sm font-bold text-ds-ink-default-default">
                  {t('triggers.execution-settings')}
                </span>
              </AccordionTrigger>
              <AccordionContent>
                <div className="flex flex-col gap-4 rounded-lg bg-ds-neutral-muted-disabled p-4 pt-2">
                  <div className="flex items-center gap-2">
                    <Input
                      id="max_per_hour"
                      title={t('triggers.max-per-hour')}
                      placeholder={t('triggers.max-per-hour-placeholder')}
                      type="number"
                      value={formData.max_executions_per_hour || ''}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          max_executions_per_hour: e.target.value
                            ? parseInt(e.target.value)
                            : undefined,
                        })
                      }
                      min={0}
                    />
                    <Input
                      id="max_per_day"
                      title={t('triggers.max-per-day')}
                      placeholder={t('triggers.max-per-day-placeholder')}
                      type="number"
                      value={formData.max_executions_per_day || ''}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          max_executions_per_day: e.target.value
                            ? parseInt(e.target.value)
                            : undefined,
                        })
                      }
                      min={0}
                    />
                  </div>
                </div>
              </AccordionContent>
            </AccordionItem>
          </Accordion>
        )}
      </div>
    );
  };

  const getDialogTitle = () => {
    return selectedTrigger
      ? t('triggers.edit-trigger-agent')
      : t('triggers.create-trigger-agent');
  };

  const renderFooter = () => {
    return (
      <DialogFooter>
        <div className="flex w-full justify-end gap-2">
          {selectedTrigger && (
            <Button variant="ghost" onClick={handleClose} disabled={isLoading}>
              {t('triggers.cancel')}
            </Button>
          )}
          <Button
            variant="primary"
            onClick={() => handleSubmit()}
            disabled={
              isLoading ||
              (!selectedTrigger &&
                Boolean(sourceProjectId) &&
                !taskDraftReviewed)
            }
          >
            {isLoading
              ? selectedTrigger
                ? t('triggers.updating')
                : t('triggers.creating')
              : selectedTrigger
                ? t('triggers.update')
                : t('triggers.create')}
          </Button>
        </div>
      </DialogFooter>
    );
  };

  return (
    <>
      <Dialog open={isOpen} onOpenChange={onOpenChange}>
        <DialogContent
          size="md"
          showCloseButton={true}
          onClose={handleClose}
          onCloseAutoFocus={onCloseAutoFocus}
          onInteractOutside={keepOpenWhileSecretShown}
          aria-describedby={undefined}
          className="h-[min(90vh,100dvh)] max-h-[min(90vh,100dvh)] min-h-0"
        >
          <DialogHeader title={getDialogTitle()} />
          <DialogContentSection className="scrollbar-overlay min-h-0 flex-1 p-0">
            {renderCreateContent()}
          </DialogContentSection>
          {renderFooter()}
        </DialogContent>
      </Dialog>

      {/* Webhook Success Dialog */}
      <Dialog
        open={isWebhookSuccessOpen}
        onOpenChange={handleWebhookSuccessOpenChange}
      >
        <DialogContent
          size="md"
          showCloseButton={true}
          onInteractOutside={keepOpenWhileSecretShown}
          aria-describedby={undefined}
        >
          <DialogHeader
            className="!rounded-t-xl border-x-0 border-t-0 border-b border-ds-hairline-default-default p-md"
            title={t('triggers.webhook-created-title')}
          />

          <DialogContentSection className="scrollbar-overlay p-0">
            {/* Automation details section */}
            <div className="flex flex-col items-center justify-center gap-2 p-4">
              <motion.div
                initial={
                  shouldReduceMotion
                    ? { opacity: 0 }
                    : { opacity: 0, transform: 'scale(0.95)' }
                }
                animate={
                  shouldReduceMotion
                    ? { opacity: 1 }
                    : { opacity: 1, transform: 'scale(1)' }
                }
                transition={{
                  duration: shouldReduceMotion ? 0.16 : 0.24,
                  ease: [0.23, 1, 0.32, 1],
                }}
                className="flex h-16 w-16 items-center justify-center rounded-full bg-ds-bg-status-completed-subtle-default shadow-sm"
              >
                <DsIcon
                  icon={WebhookIcon}
                  recipe="illustration"
                  illustrationSize={32}
                  className="text-ds-icon-status-completed-default-default"
                />
              </motion.div>
              <motion.div
                initial={
                  shouldReduceMotion
                    ? { opacity: 0 }
                    : { opacity: 0, transform: 'translateY(4px)' }
                }
                animate={
                  shouldReduceMotion
                    ? { opacity: 1 }
                    : { opacity: 1, transform: 'translateY(0px)' }
                }
                transition={{
                  duration: shouldReduceMotion ? 0.16 : 0.2,
                  delay: shouldReduceMotion ? 0 : 0.05,
                  ease: [0.23, 1, 0.32, 1],
                }}
                className="flex flex-col gap-2 px-4 pt-2"
              >
                <div className="text-lg font-bold text-ds-ink-default-default">
                  {formData.name}
                </div>
                {formData.description && (
                  <div className="line-clamp-2 text-sm text-ds-ink-muted-default">
                    {formData.description}
                  </div>
                )}
                <Badge variant="default">{formData.webhook_method}</Badge>
              </motion.div>
            </div>

            {/* Webhook URL Section */}
            <div className="flex flex-col p-4">
              <div className="mb-4 flex items-center justify-start gap-2">
                <Label className="font-semibold text-ds-ink-default-default">
                  {t('triggers.your-webhook-url')}
                </Label>
                <TooltipSimple content={t('triggers.webhook-instructions')}>
                  <DsIcon
                    icon={CircleAlert}
                    className="cursor-pointer text-ds-ink-default-default"
                    onClick={(e) => e.stopPropagation()}
                  />
                </TooltipSimple>
              </div>

              <div className="flex flex-row items-center justify-start gap-4 rounded-xl bg-ds-neutral-subtle-default p-4">
                <div className="w-full font-mono text-sm break-all text-ds-ink-default-default">
                  {`${import.meta.env.VITE_PROXY_URL}/api${createdWebhookUrl}`}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={handleCopyWebhookUrl}
                >
                  <DsIcon icon={Copy} />
                  {t('triggers.copy')}
                </Button>
              </div>
            </div>

            {createdWebhook &&
              supportsWebhookSecret(createdWebhook.trigger) && (
                <div className="p-4 pt-0">
                  <WebhookSigningSecret
                    trigger={createdWebhook.trigger}
                    initialSecret={createdWebhook.secret}
                    onSecretShown={() => setIsSecretShown(true)}
                  />
                </div>
              )}
          </DialogContentSection>

          {/* Info Tip Section */}
          {/* <div className="flex flex-col p-4">
                        <div className="flex flex-row items-start justify-start bg-ds-bg-status-splitting-subtle-default rounded-xl p-4">
                            <Globe className="w-5 h-5 text-ds-text-status-splitting-strong-default" />
                            <div className="flex flex-col items-start justify-start gap-2 pl-4">
                                <div className="text-ds-text-base font-semibold text-ds-text-status-splitting-strong-default">
                                    {t("triggers.webhook-tip-title")}
                                </div>
                                <div className="text-ds-text-base text-ds-text-status-splitting-strong-default opacity-60 leading-relaxed">
                                    {t("triggers.webhook-tip-description")}
                                </div>
                            </div>
                        </div>
                    </div> */}

          {/* Footer */}
          <DialogFooter>
            <Button
              variant="primary"
              size="md"
              onClick={() => handleWebhookSuccessOpenChange(false)}
            >
              {t('triggers.got-it')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

// Trigger button component
type TriggerDialogButtonProps = {
  selectedTrigger?: Trigger | null;
  onTriggerCreating?: (triggerData: TriggerInput) => void;
  onTriggerCreated?: (triggerData: TriggerInput) => void;
  buttonVariant?: 'primary' | 'secondary' | 'outline' | 'ghost';
  buttonSize?: 'xxs' | 'xs' | 'sm' | 'md' | 'lg' | 'icon';
  buttonText?: string;
  buttonIcon?: React.ReactNode;
  className?: string;
  initialTaskPrompt?: string;
  disabled?: boolean;
  disabledTooltip?: string;
};

export const TriggerDialogButton: React.FC<TriggerDialogButtonProps> = ({
  selectedTrigger = null,
  onTriggerCreating,
  onTriggerCreated,
  buttonVariant = 'primary',
  buttonSize = 'md',
  buttonText,
  buttonIcon,
  className,
  initialTaskPrompt = '',
  disabled = false,
  disabledTooltip,
}) => {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);

  const buttonElement = (
    <Button
      variant={buttonVariant}
      size={buttonSize}
      onClick={() => !disabled && setIsOpen(true)}
      className={className}
      disabled={disabled}
    >
      {buttonIcon || <DsIcon icon={Plus} className="mr-2" />}
      {buttonText || t('triggers.add-trigger')}
    </Button>
  );

  return (
    <>
      {disabled && disabledTooltip ? (
        <TooltipSimple content={disabledTooltip}>{buttonElement}</TooltipSimple>
      ) : (
        buttonElement
      )}
      <TriggerDialog
        selectedTrigger={selectedTrigger}
        onTriggerCreating={onTriggerCreating}
        onTriggerCreated={onTriggerCreated}
        isOpen={isOpen}
        onOpenChange={setIsOpen}
        initialTaskPrompt={initialTaskPrompt}
      />
    </>
  );
};

export default TriggerDialog;
