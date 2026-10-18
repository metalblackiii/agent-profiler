// @ts-nocheck
// Token usage per API request in Claude Code transcripts. One response flushes
// as several assistant rows sharing a requestId. Main-thread rows repeat the
// final usage; subagent rows carry a running output_tokens total, so only the
// last row holds the response's real count.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dedupeUsagesByRequestId, toTraces } from '../lib/claude-code/traces.js';

let uuidCounter = 0;
const rec = (fields) => ({
  uuid: `u${++uuidCounter}`,
  parentUuid: null,
  timestamp: '2026-10-18T12:00:00.000Z',
  ...fields,
});

const usage = (output) => ({
  input_tokens: 3,
  output_tokens: output,
  cache_read_input_tokens: 100,
  cache_creation_input_tokens: 10,
});

const assistantRow = (requestId, output, content = [{ type: 'text', text: 'x' }]) =>
  rec({
    type: 'assistant',
    requestId,
    message: {
      id: `msg_${requestId}`,
      role: 'assistant',
      model: 'claude-test',
      content,
      stop_reason: 'end_turn',
      usage: usage(output),
    },
  });

const chain = (records) => {
  let prev = null;
  return records.map((r) => {
    const out = { ...r, parentUuid: prev };
    prev = out.uuid;
    return out;
  });
};

test('repeated identical usage rows count once per request', () => {
  const records = [assistantRow('req_a', 40), assistantRow('req_a', 40), assistantRow('req_b', 7)];
  const usages = dedupeUsagesByRequestId(records, records.keys());
  assert.deepEqual(
    usages.map((u) => u.output_tokens),
    [40, 7],
  );
});

test('streamed rows with a running output total keep the final count', () => {
  const records = [
    assistantRow('req_a', 2),
    assistantRow('req_b', 5),
    assistantRow('req_a', 9),
    assistantRow('req_a', 31),
  ];
  const usages = dedupeUsagesByRequestId(records, records.keys());
  assert.deepEqual(
    usages.map((u) => u.output_tokens),
    [31, 5],
    'one usage per request, in first-seen order, with the largest output count',
  );
  assert.equal(usages[0].cache_read_input_tokens, 100);
});

test('inference span reports the final output count of a streamed response', () => {
  const records = chain([
    rec({ type: 'user', message: { role: 'user', content: 'go' } }),
    assistantRow('req_a', 2, [{ type: 'thinking', thinking: 'hmm' }]),
    assistantRow('req_a', 18, [{ type: 'text', text: 'done' }]),
  ]);
  const traces = toTraces('s1', { main: records, subagents: [] });
  const spans = [];
  const walk = (node) => {
    if (!node) return;
    spans.push(node);
    for (const child of node.children ?? []) walk(child);
  };
  for (const trace of traces) walk(trace.root);
  const outputs = spans
    .map((s) => s.attributes?.['gen_ai.usage.output_tokens'])
    .filter((v) => v !== undefined);
  assert.ok(outputs.length > 0, 'an inference span carries usage attributes');
  assert.ok(outputs.includes(18), `expected the final count 18, got ${outputs.join(',')}`);
  assert.ok(!outputs.includes(2), 'the first streamed row must not be reported');
});
