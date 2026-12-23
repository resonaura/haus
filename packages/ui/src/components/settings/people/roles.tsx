/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

import type { PersonRole } from '@haus/core/transport';
import { Select } from '@kgx/ui';

const ROLES: readonly { readonly value: PersonRole; readonly label: string }[] = [
  { value: 'admin', label: 'Runs the home' },
  { value: 'member', label: 'Lives here' },
  { value: 'guest', label: 'Guest' },
];

/** What somebody may do in the home, in words of a home. */
export function RoleSelect({
  id,
  label,
  role,
  disabled,
  onRole,
}: {
  readonly id: string;
  readonly label: string;
  readonly role: PersonRole;
  readonly disabled: boolean;
  readonly onRole: (role: PersonRole) => void;
}) {
  return (
    <Select<PersonRole>
      id={id}
      aria-label={label}
      value={role}
      items={ROLES}
      disabled={disabled}
      onChange={onRole}
    />
  );
}
