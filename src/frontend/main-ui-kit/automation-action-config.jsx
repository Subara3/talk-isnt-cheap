/**
 * Configuration form of the Jira Automation action "Check voice usage rights".
 * One input: the work item key, usually the smart value {{issue.key}}.
 */
import React from 'react';
import ForgeReconciler, { Form, Label, Text, Textfield, useForm, useProductContext } from '@forge/react';
import { view } from '@forge/bridge';

const DEFAULT_KEY = '{{issue.key}}';

function ConfigForm({ context }) {
  const inputs = context.extension?.data?.inputs || {};
  const form = useForm({ defaultValues: { issueKey: inputs.issueKey || DEFAULT_KEY } });
  const { handleSubmit, register, getValues } = form;
  const { onChange, ...rest } = register('issueKey', { required: true });
  return (
    <Form onSubmit={handleSubmit((data) => view.submit(data))}>
      <Label labelFor="issueKey">Work item key</Label>
      <Textfield
        {...rest}
        id="issueKey"
        onChange={(e) => {
          onChange(e);
          view.submit({ ...getValues(), issueKey: e.target.value });
        }}
      />
      <Text>
        Use {DEFAULT_KEY} for the work item of the rule. Later steps can read the result as smart values, for example
        whether the job is ready to deliver, the licence end date, days left and the renewal fee.
      </Text>
    </Form>
  );
}

function App() {
  const context = useProductContext();
  return context ? <ConfigForm context={context} /> : <Text>Loading…</Text>;
}

ForgeReconciler.render(<App />);
