import { z } from 'zod';
import { validSshHost, validSshUser, validWslDistro } from '../../shared/companion-screen';
import { isSshIdentityPath } from '../../shared/ssh-identity-path';

const portSchema = z.number().int().min(1).max(65535);
export const companionEndpointSchema = z.strictObject({
  host: z.string().refine(validSshHost),
  user: z.string().refine(validSshUser).optional(),
  port: portSchema.optional(),
  keyPath: z
    .string()
    .min(1)
    .max(4096)
    .refine((path) => !!path.trim() && isSshIdentityPath(path))
    .optional(),
  remoteVncPort: portSchema.optional(),
  wslDistro: z.string().refine(validWslDistro).optional(),
});
export const companionScreenOptionsSchema = companionEndpointSchema.extend({
  vncPassword: z.string().max(128).optional(),
});

export const companionScreenSaveCredentialSchema = companionEndpointSchema.extend({
  password: z.string().min(1).max(128),
  remember: z.boolean().default(true),
});

export const companionVncBootstrapSchema = companionEndpointSchema.extend({
  remoteVncPort: z.union([z.literal(5900), z.literal(5901)]).optional(),
});
