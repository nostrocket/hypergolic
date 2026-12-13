import {createContext} from 'react';
import type {ShellAudio} from './shell-audio';

export const ShellAudioContext = createContext<ShellAudio | null>(null);
