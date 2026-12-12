import { createServer } from 'node:http';

export const archiveFixtureSudo = 'newcc-e2e-sudo-canary';
export const archiveFixtureSecret = 'newcc-e2e-secret-canary';

export async function startSemanticArchiveProvider(
  approvalCommand?: () => string,
  sudoCommand?: string
) {
  let requests = 0;
  let next: { requested: () => void; released: Promise<void>; release: () => void } | null = null;
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.url !== '/v1/chat/completions') {
      response.end(JSON.stringify({ data: [{ id: 'archive-fixture' }] }));
      return;
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const prompt = body.messages?.find((item: { role: string }) => item.role === 'system');
    const instruction = typeof prompt?.content === 'string' ? prompt.content : '';
    const coverageJson = instruction.split('Set coverage exactly to: ')[1];
    const latest = body.messages?.at(-1);
    const latestContent = JSON.stringify(latest?.content ?? '');
    if (
      approvalCommand &&
      (latestContent.includes('Run the clarification fixture') ||
        latestContent.includes('Run the guarded fixture') ||
        latestContent.includes('Run the secret fixture') ||
        (sudoCommand && latestContent.includes('Run the sudo fixture')) ||
        latest?.role === 'tool')
    ) {
      const calls = {
        clarify: {
          id: 'clarify-fixture',
          name: 'clarify',
          arguments: {
            questions: [
              { question: 'Choose a verification color', choices: ['Red', 'Blue'] },
              { question: 'Enter the verification label' },
            ],
          },
        },
        secret: {
          id: 'secret-fixture',
          name: 'skill_view',
          arguments: { name: 'local-secret-fixture' },
        },
        sudo: { id: 'sudo-fixture', name: 'terminal', arguments: { command: sudoCommand } },
        terminal: {
          id: 'discard-fixture',
          name: 'terminal',
          arguments: { command: approvalCommand() },
        },
      };
      const call = latestContent.includes('Run the clarification fixture')
        ? calls.clarify
        : latestContent.includes('Run the secret fixture')
          ? calls.secret
          : sudoCommand && latestContent.includes('Run the sudo fixture')
            ? calls.sudo
            : calls.terminal;
      const tool = latest.role !== 'tool';
      let completed = 'Guarded fixture finished';
      if (latest.tool_call_id === calls.clarify.id) {
        completed =
          latestContent.includes('Blue') && latestContent.includes('round-trip-label')
            ? 'Clarification fixture received both answers'
            : 'Clarification fixture did not receive both answers';
      } else if (latest.tool_call_id === calls.sudo.id) {
        completed =
          latestContent.includes('fixture-sudo-received-input') &&
          !JSON.stringify(body.messages).includes(archiveFixtureSudo)
            ? 'Sudo fixture received masked input'
            : 'Sudo fixture did not receive masked input';
      } else if (latest.tool_call_id === calls.secret.id) {
        completed = JSON.stringify(body.messages).includes(archiveFixtureSecret)
          ? 'Secret fixture leaked its value to the model'
          : 'Secret fixture finished without seeing its value';
      }
      const message = tool
        ? {
            role: 'assistant',
            content: null,
            tool_calls: [
              {
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.arguments) },
              },
            ],
          }
        : { role: 'assistant', content: completed };
      const finish = tool ? 'tool_calls' : 'stop';
      if (body.stream) {
        response.setHeader('Content-Type', 'text/event-stream');
        const delta = tool
          ? { ...message, tool_calls: message.tool_calls!.map((item) => ({ ...item, index: 0 })) }
          : message;
        response.end(
          'data: ' +
            JSON.stringify({
              id: 'guarded',
              choices: [{ index: 0, delta, finish_reason: finish }],
            }) +
            '\n\ndata: [DONE]\n\n'
        );
      } else {
        response.setHeader('Content-Type', 'application/json');
        response.end(
          JSON.stringify({ id: 'guarded', choices: [{ index: 0, message, finish_reason: finish }] })
        );
      }
      return;
    }
    if (!coverageJson) {
      response.statusCode = 400;
      response.end(JSON.stringify({ error: { message: 'Expected archive coverage instruction' } }));
      return;
    }
    requests++;
    if (next) {
      const current = next;
      current.requested();
      await current.released;
      if (next === current) next = null;
    }
    const coverage = JSON.parse(coverageJson);
    const content = {
      ...Object.fromEntries(coverage.sections_generated.map((section: string) => [section, []])),
      schema_version: 1,
      overview: 'Generated through the loopback provider',
      current_state: 'Archived and ready for review',
      coverage,
    };
    response.setHeader('Content-Type', 'application/json');
    response.end(
      JSON.stringify({
        id: 'archive-fixture',
        object: 'chat.completion',
        model: body.model,
        created: 1,
        choices: [
          {
            index: 0,
            finish_reason: 'stop',
            message: {
              role: 'assistant',
              content: JSON.stringify(content),
            },
          },
        ],
        usage: { prompt_tokens: 50, completion_tokens: 30, total_tokens: 80 },
      })
    );
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('archive fixture unavailable');
  return {
    provider: {
      provider: 'custom',
      model: 'archive-fixture',
      base_url: `http://127.0.0.1:${address.port}/v1`,
    },
    get requests() {
      return requests;
    },
    holdNextRequest() {
      if (next) throw new Error('Archive provider already has a held request');
      const requested = Promise.withResolvers<void>();
      const released = Promise.withResolvers<void>();
      next = {
        requested: requested.resolve,
        released: released.promise,
        release: released.resolve,
      };
      return { requested: requested.promise, release: released.resolve };
    },
    close() {
      next?.release();
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
