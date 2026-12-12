#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';

function createServer() {
  const server = new McpServer({
    name: 'new-cc-verify-echo',
    version: '1.0.0',
  });

  server.registerTool(
    'echo',
    {
      description: 'Echo a short verification string.',
      inputSchema: z.object({
        text: z.string(),
      }),
    },
    async ({ text }) => ({
      content: [
        {
          type: 'text',
          text: `echo:${text}`,
        },
      ],
    })
  );

  return server;
}

serveStdio(createServer);
console.error('new-cc verify MCP echo server running');
