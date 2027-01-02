/**
 * First-run administrator bootstrap now lives in the generic ACK runtime
 * (`@relayforge/ack-server`) so independent Hosts can seed their initial
 * organization/administrator without depending on the Engineering Backend.
 *
 * This module is kept as a compatibility re-export for existing tests and the
 * Engineering Host CLI.
 */
export {
  bootstrapInitialAdmin,
  type BootstrapInput,
  type BootstrapResult,
} from '@relayforge/ack-server';
