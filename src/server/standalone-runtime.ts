/**
 * Minimal `PluginRuntime["channel"]` stand-in for standalone mode.
 *
 * Upstream 3.0 rewrote `processOneMessage` around the gateway-injected channel
 * runtime and its first statement rejects a missing one.  The standalone server
 * has no gateway, so it supplies this object instead and forks out of the
 * upstream pipeline once inbound preparation is done (see `process-message.ts`).
 *
 * Only the members reached *before* `routing.resolveAgentRoute` are implemented.
 * Everything else throws, so a future upstream change that moves new work ahead
 * of the fork point fails loudly instead of silently doing nothing.
 */

import type { PluginRuntime } from "openclaw/plugin-sdk/core";
import * as commandAuth from "openclaw/plugin-sdk/command-auth";

import { standaloneMediaSave } from "../media/standalone-media-save.js";

type ChannelRuntime = PluginRuntime["channel"];

function unsupported(member: string): never {
  throw new Error(
    `standalone channel runtime: ${member} is gateway-only and must not be reached in standalone mode. ` +
      `If upstream moved this call before the replyProvider fork in processOneMessage, the fork needs updating.`,
  );
}

/**
 * The `commands` surface actually used by inbound processing: the authorization
 * predicate (a pure function re-exported by the SDK) plus the three siblings the
 * type requires.  None of them touch the gateway.
 */
const commands: ChannelRuntime["commands"] = {
  shouldComputeCommandAuthorized: commandAuth.shouldComputeCommandAuthorized,
  shouldHandleTextCommands: commandAuth.shouldHandleTextCommands,
  isControlCommandMessage: commandAuth.isControlCommandMessage,
  resolveCommandAuthorizedFromAuthorizers: commandAuth.resolveCommandAuthorizedFromAuthorizers,
};

/**
 * Media storage for inbound attachments.
 *
 * Deliberately omits the rest of the `media` surface: standalone mode only ever
 * saves a downloaded buffer, never reads remote media through the runtime.
 */
const media = {
  saveMediaBuffer: standaloneMediaSave as unknown as ChannelRuntime["media"]["saveMediaBuffer"],
} as ChannelRuntime["media"];

export function createStandaloneChannelRuntime(): ChannelRuntime {
  return {
    commands,
    media,
    routing: {
      get resolveAgentRoute(): never {
        return unsupported("routing.resolveAgentRoute");
      },
      get buildAgentSessionKey(): never {
        return unsupported("routing.buildAgentSessionKey");
      },
    } as unknown as ChannelRuntime["routing"],
    session: new Proxy({} as ChannelRuntime["session"], {
      get: (_target, key) => unsupported(`session.${String(key)}`),
    }),
    reply: new Proxy({} as ChannelRuntime["reply"], {
      get: (_target, key) => unsupported(`reply.${String(key)}`),
    }),
    pairing: new Proxy({} as ChannelRuntime["pairing"], {
      get: (_target, key) => unsupported(`pairing.${String(key)}`),
    }),
    activity: new Proxy({} as ChannelRuntime["activity"], {
      get: (_target, key) => unsupported(`activity.${String(key)}`),
    }),
    debounce: new Proxy({} as ChannelRuntime["debounce"], {
      get: (_target, key) => unsupported(`debounce.${String(key)}`),
    }),
    outbound: new Proxy({} as ChannelRuntime["outbound"], {
      get: (_target, key) => unsupported(`outbound.${String(key)}`),
    }),
  } as ChannelRuntime;
}
