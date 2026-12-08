import { createContext } from 'react';
import type { SettingsActions } from './Shell';

export const PublishedUpdateContext = createContext<SettingsActions['checkPublishedUpdate'] | null>(null);
