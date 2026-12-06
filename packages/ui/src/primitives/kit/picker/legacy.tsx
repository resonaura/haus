/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import type { HostSelectProps } from '../../../renderers/host.js';
import { Select } from '../select.js';
import { SelectFormInput } from './form.js';

/** Compatibility facade for callers using the former platform select API. */
export function SelectInput(props: HostSelectProps) {
  if (props.ariaHidden || props.tabIndex === -1) return <SelectFormInput {...props} />;
  return (
    <Select
      id={props.id}
      name={props.name}
      value={props.value}
      values={props.values}
      multiple={props.multiple}
      items={props.options}
      disabled={props.disabled}
      required={props.required}
      aria-label={props.ariaLabel}
      aria-invalid={props.ariaInvalid}
      className={props.className}
      style={props.style}
      onChange={props.onChange}
      onMultiChange={props.onMultiChange}
    />
  );
}
