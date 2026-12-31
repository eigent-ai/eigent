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

import { ProgressInstall } from '@/components/ui/progress-install';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

describe('ProgressInstall', () => {
  it('sweeps a light over the filled part while work goes on', () => {
    render(<ProgressInstall value={42} working aria-label="Setup progress" />);
    expect(
      screen.getByRole('progressbar', { name: 'Setup progress' })
    ).toHaveAttribute('aria-valuenow', '42');
    expect(screen.getByTestId('progress-install-sheen')).toHaveStyle({
      width: '42%',
    });
  });

  it('has no light when idle or full', () => {
    const { rerender } = render(<ProgressInstall value={42} />);
    expect(screen.queryByTestId('progress-install-sheen')).toBeNull();
    rerender(<ProgressInstall value={100} working />);
    expect(screen.queryByTestId('progress-install-sheen')).toBeNull();
  });
});
