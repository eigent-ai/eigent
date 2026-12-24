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

import { DsIcon } from '@/components/ui/ds-icon';
import { useSessionPageTabStore } from '@/hooks/useSessionPageTabStore';
import { useHost } from '@/host';
import {
  CONNECTOR_CHIP_ICON_CLASSES,
  connectorChipIconUrl,
  connectorChipLabel,
} from '@/lib/connectorChipIcon';
import type { InlineFileKind } from '@/lib/inlineFileTokens';
import { labelOfFileToken } from '@/lib/inlineFileTokens';
import {
  RICH_CONNECTOR_STYLE_CLASSES,
  RICH_SKILL_STYLE_CLASSES,
  RICH_TAG_BASE_STYLE_CLASSES,
  hashSkillLabel,
  httpUrlOrNull,
  isSafeSkillFolderName,
  tokenizeRichPlainText,
} from '@/lib/richText';
import { cn } from '@/lib/utils';
import { FileText, Folder, Image, type LucideIcon } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

/** Same tokens as `UserMessageCard` body (13px / 20px). */
export const USER_MESSAGE_BODY_STYLE = {
  fontSize: 'var(--fontSize-sm, 13px)',
  lineHeight: 'var(--lineHeight-14, 20px)',
} as const;

const SKILL_TAG_REGEX = /\{\{([^}]+)\}\}/g;

type ContentNode =
  { type: 'text'; value: string } | { type: 'skill'; name: string };

function parseContentWithTags(content: string): ContentNode[] {
  const nodes: ContentNode[] = [];
  let lastIndex = 0;
  let m: RegExpExecArray | null;
  SKILL_TAG_REGEX.lastIndex = 0;
  while ((m = SKILL_TAG_REGEX.exec(content)) !== null) {
    if (m.index > lastIndex) {
      nodes.push({ type: 'text', value: content.slice(lastIndex, m.index) });
    }
    const inner = m[1].trim();
    if (inner.startsWith('@')) {
      nodes.push({ type: 'text', value: m[0] });
    } else {
      nodes.push({ type: 'skill', name: inner });
    }
    lastIndex = m.index + m[0].length;
  }
  if (lastIndex < content.length) {
    nodes.push({ type: 'text', value: content.slice(lastIndex) });
  }
  return nodes.length > 0 ? nodes : [{ type: 'text', value: content }];
}

/** The files a sent message carries, by the label of their `[label]` token. */
export interface UserMessageInlineFiles {
  kinds: ReadonlyMap<string, InlineFileKind>;
  /** Opens the file behind a token; without it the chip is display-only. */
  onOpen?: (label: string) => void;
}

const FILE_KIND_ICON: Record<InlineFileKind, LucideIcon> = {
  file: FileText,
  folder: Folder,
  image: Image,
};

/** Same geometry as the composer's file chip, so a sent prompt reads the same. */
const FILE_CHIP_CLASSES =
  'mx-px inline-flex h-ds-control-xs max-w-48 items-center rounded-ds-compact-control bg-ds-neutral-default-default pr-ds-6 align-baseline !text-ds-text-base !font-normal text-ds-ink-default-default';

function renderFileChip(
  token: string,
  key: string,
  files: UserMessageInlineFiles
): ReactNode {
  const label = labelOfFileToken(token);
  const kind = files.kinds.get(label) ?? 'file';
  const contents = (
    <>
      <span className="flex size-ds-control-xs shrink-0 items-center justify-center text-ds-ink-muted-default">
        <DsIcon icon={FILE_KIND_ICON[kind]} recipe="main-compact" />
      </span>
      <span className="sr-only">[</span>
      <span className="min-w-0 self-baseline truncate py-ds-2">{label}</span>
      <span className="sr-only">]</span>
    </>
  );
  if (!files.onOpen) {
    return (
      <span
        key={key}
        title={label}
        data-user-message-file={kind}
        className={FILE_CHIP_CLASSES}
      >
        {contents}
      </span>
    );
  }
  const onOpen = files.onOpen;
  return (
    <button
      key={key}
      type="button"
      title={label}
      data-user-message-file={kind}
      onClick={(event) => {
        event.stopPropagation();
        onOpen(label);
      }}
      className={cn(
        FILE_CHIP_CLASSES,
        'cursor-pointer border-0 border-x-0 border-y-0 transition-colors [font:inherit] hover:bg-ds-neutral-default-hover'
      )}
    >
      {contents}
    </button>
  );
}

function renderMessageRichSegments(
  text: string,
  keyPrefix: string,
  /** When set, URL clicks open here (the session's preview browser) instead
   *  of following the anchor out of the app. */
  onOpenUrl?: (url: string) => void,
  files?: UserMessageInlineFiles
): ReactNode {
  const fileLabels =
    files && files.kinds.size > 0 ? new Set(files.kinds.keys()) : undefined;
  return tokenizeRichPlainText(text, { fileLabels }).map((seg, i) => {
    const key = `${keyPrefix}-${i}`;
    if (seg.type === 'text') {
      return <span key={key}>{seg.text}</span>;
    }
    if (seg.type === 'file' && files) {
      return renderFileChip(seg.text, key, files);
    }
    if (seg.type === 'url') {
      const href = httpUrlOrNull(seg.text);
      if (href) {
        return (
          <a
            key={key}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="text-ds-text-information-default-default underline decoration-ds-border-information-default-default underline-offset-2"
            onClick={(e) => {
              e.stopPropagation();
              if (onOpenUrl) {
                e.preventDefault();
                onOpenUrl(href);
              }
            }}
          >
            {seg.text}
          </a>
        );
      }
      return <span key={key}>{seg.text}</span>;
    }
    if (seg.type === 'connector') {
      return (
        <span
          key={key}
          className={cn(
            RICH_TAG_BASE_STYLE_CLASSES,
            RICH_CONNECTOR_STYLE_CLASSES
          )}
        >
          <img
            src={connectorChipIconUrl(seg.text)}
            alt=""
            aria-hidden
            draggable={false}
            className={CONNECTOR_CHIP_ICON_CLASSES}
          />
          <span className="sr-only">@</span>
          {connectorChipLabel(seg.text)}
        </span>
      );
    }
    const clsIdx = hashSkillLabel(seg.text) % RICH_SKILL_STYLE_CLASSES.length;
    return (
      <span
        key={key}
        className={cn(
          RICH_TAG_BASE_STYLE_CLASSES,
          RICH_SKILL_STYLE_CLASSES[clsIdx]
        )}
      >
        {seg.text}
      </span>
    );
  });
}

export type UserMessageRichVariant = 'card' | 'compact';

export interface UserMessageRichContentProps {
  content: string;
  variant?: UserMessageRichVariant;
  className?: string;
  /** Attached files: their `[label]` tokens show as chips, not raw text. */
  files?: UserMessageInlineFiles;
}

/**
 * Read-only rich body: `{{skill}}`, `#skill`, URLs and attached `[file]`
 * tokens — matches `UserMessageCard`.
 * `{{@…}}` is shown as plain text until a dedicated mention renderer exists.
 */
export function UserMessageRichContent({
  content,
  variant = 'card',
  className,
  files,
}: UserMessageRichContentProps) {
  const { t } = useTranslation();
  const host = useHost();
  const openBrowserPreview = useSessionPageTabStore(
    (s) => s.openBrowserPreview
  );
  const contentNodes = parseContentWithTags(content);

  const handleOpenSkillFolder = (skillName: string) => {
    if (!isSafeSkillFolderName(skillName)) return;
    host?.electronAPI?.openSkillFolder?.(skillName);
  };

  // Desktop: links open in this project's preview browser; on the web host
  // (no embedded browser) the anchor's target=_blank fallback applies.
  const handleOpenUrl = host?.electronAPI ? openBrowserPreview : undefined;

  const bodyClass =
    variant === 'card'
      ? 'text-ds-ink-default-default font-sans relative z-0 break-words whitespace-pre-wrap'
      : 'text-ds-ink-muted-default font-sans relative z-0 min-w-0 break-words font-normal line-clamp-1';

  return (
    <div className={cn('min-w-0', className)}>
      <span style={USER_MESSAGE_BODY_STYLE} className={cn('block', bodyClass)}>
        {contentNodes.map((node, i) => {
          if (node.type === 'text') {
            return (
              <Fragment key={i}>
                {renderMessageRichSegments(
                  node.value,
                  `n${i}`,
                  handleOpenUrl,
                  files
                )}
              </Fragment>
            );
          }
          const skillToken = `#${node.name}`;
          const clsIdx =
            hashSkillLabel(skillToken) % RICH_SKILL_STYLE_CLASSES.length;
          return (
            <button
              key={i}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleOpenSkillFolder(node.name);
              }}
              title={t('chat.open-skill-folder', {
                defaultValue: 'Open skill folder',
              })}
              className={cn(
                'mx-0 cursor-pointer border-0 border-x-0 border-y-0 [font:inherit] hover:opacity-90',
                RICH_TAG_BASE_STYLE_CLASSES,
                RICH_SKILL_STYLE_CLASSES[clsIdx]
              )}
            >
              <span className="!text-ds-text-base !font-normal">
                {skillToken}
              </span>
            </button>
          );
        })}
      </span>
    </div>
  );
}
