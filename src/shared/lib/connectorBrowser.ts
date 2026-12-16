import { createContext } from 'react';

export { connectorWebsite } from '../../../electron/shared/connector-websites';

// Page navigation is a user action. It never changes a profile's connector grant.
// The host resolves a service ID again at the point of opening. No URL comes from chat.
export interface ConnectorBrowserActions {
  open?: (service: string) => Promise<void>;
  prepare?: (text: string) => void;
}

export const ConnectorBrowserContext = createContext<ConnectorBrowserActions>({});
