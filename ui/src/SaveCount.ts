import { createContext } from 'react';

/** How often settings were saved since the app opened. What asked with the settings before asks anew when it grows. */
export const SaveCount = createContext(0);
