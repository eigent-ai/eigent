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

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  CODE_FONTS,
  DEFAULT_CODE_FONT,
  DEFAULT_TEXT_FONT,
  INTERFACE_FONTS,
  codeFontFamily,
  textFontFamily,
} from '@/lib/fontPreferences';
import { useAuthStore } from '@/store/authStore';
import { useTranslation } from 'react-i18next';
import { SettingsRow } from '../SettingsRowGroup';

export function FontSetting({ channel }: { channel: 'text' | 'code' }) {
  const { t } = useTranslation();
  const code = channel === 'code';
  const saved = useAuthStore((s) => (code ? s.codeFont : s.textFont));
  const setFont = useAuthStore((s) => (code ? s.setCodeFont : s.setTextFont));
  const options = code ? CODE_FONTS : INTERFACE_FONTS;
  const title = code ? t('setting.code-font') : t('setting.interface-font');

  const optionLabel = (name: string) => {
    if (name === DEFAULT_TEXT_FONT) return `${name} (${t('setting.default')})`;
    if (name === DEFAULT_CODE_FONT || name === 'system-ui')
      return t('setting.system-default');
    return name;
  };

  return (
    <SettingsRow
      title={title}
      description={
        code
          ? t('setting.code-font-description')
          : t('setting.interface-font-description')
      }
      actionClassName="w-full @lg:w-[280px]"
      action={
        <Select
          value={options.includes(saved) ? saved : options[0]}
          onValueChange={setFont}
        >
          <SelectTrigger
            variant="secondary"
            wrapperClassName="w-full"
            aria-label={title}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent fitTrigger>
            {options.map((name) => (
              <SelectItem key={name} value={name}>
                <span
                  style={{
                    fontFamily: code
                      ? codeFontFamily(name)
                      : (textFontFamily(name) ?? DEFAULT_TEXT_FONT),
                  }}
                >
                  {optionLabel(name)}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  );
}
