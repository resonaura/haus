/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal } from 'react-dom';
import { Button, HausForm, HausUiProvider, Select, Stack } from '@haus/ui/primitives';

const items = [
  { value: 'auto', label: 'Automatic' },
  { value: 'offline', label: 'Unavailable', disabled: true },
  { value: 'miku', label: 'Miku' },
];
function Fixture() {
  const [value, setValue] = useState('auto');
  const [values, setValues] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [revision, setRevision] = useState(0);
  return (
    <Stack gapPx={16}>
      <HausForm id="fixture-form" onSubmit={() => undefined}>
        <Stack gapPx={16}>
          <Select
            id="single"
            name="mode"
            items={items}
            value={value}
            onChange={setValue}
            disabled={pending}
            aria-label="Processor"
          />
          <Select
            id="many"
            name="processors"
            items={items}
            multiple
            required
            values={values}
            onMultiChange={setValues}
            aria-label="Processors"
          />
          <Select
            id="uncontrolled"
            name="default"
            items={items}
            defaultValue="miku"
            aria-label="Default processor"
          />
          <Button id="reset-picker" type="reset">
            Reset
          </Button>
        </Stack>
      </HausForm>
      <Button id="pending" onPress={() => setPending(!pending)}>
        Pending
      </Button>
      <Button id="revision" onPress={() => setRevision(revision + 1)}>
        Revision {revision}
      </Button>
    </Stack>
  );
}
const root = document.getElementById('root');
if (!root) throw Error('Missing select fixture root');
createRoot(root).render(
  <HausUiProvider mode="dark" portal={(node) => createPortal(node, document.body)}>
    <Fixture />
  </HausUiProvider>,
);
