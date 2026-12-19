/**
 * Configuration form of the Jira Automation action "Draft voice licence renewal".
 * Inputs: the work item key (usually {{issue.key}}) and the message language.
 */
import React, { useState } from 'react';
import ForgeReconciler, { Form, Label, Select, Text, Textfield, useForm, useProductContext } from '@forge/react';
import { view } from '@forge/bridge';

const DEFAULT_KEY = '{{issue.key}}';
const LANGUAGES = [
  { label: 'English', value: 'en' },
  { label: '日本語', value: 'ja' },
];

function ConfigForm({ context }) {
  const inputs = context.extension?.data?.inputs || {};
  const initial = { issueKey: inputs.issueKey || DEFAULT_KEY, language: inputs.language || 'en' };
  const form = useForm({ defaultValues: initial });
  const { handleSubmit, register, getValues } = form;
  const { onChange, ...rest } = register('issueKey', { required: true });
  // The language comes from a Select that is not registered in the form, so
  // keep it in state and send it with every submit (including "Next").
  const [language, setLanguage] = useState(initial.language);
  const submit = (patch) => view.submit({ ...initial, ...getValues(), language, ...patch });
  return (
    <Form onSubmit={handleSubmit((data) => view.submit({ ...initial, ...data, language }))}>
      <Label labelFor="issueKey">Work item key</Label>
      <Textfield
        {...rest}
        id="issueKey"
        onChange={(e) => {
          onChange(e);
          submit({ issueKey: e.target.value });
        }}
      />
      <Label labelFor="language">Language of the message</Label>
      <Select
        inputId="language"
        options={LANGUAGES}
        defaultValue={LANGUAGES.find((l) => l.value === initial.language)}
        onChange={(o) => {
          const v = o?.value || 'en';
          setLanguage(v);
          submit({ language: v });
        }}
      />
      <Text>
        Later steps can use the offer as smart values: whether a renewal is due, the client, the fee, the new
        dates and the message, for example in a "Send email" or "Comment on work item" step.
      </Text>
    </Form>
  );
}

function App() {
  const context = useProductContext();
  return context ? <ConfigForm context={context} /> : <Text>Loading…</Text>;
}

ForgeReconciler.render(<App />);
