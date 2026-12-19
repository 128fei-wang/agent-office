import { create } from 'zustand';
import type { AgentEvent, AgentSessionSummary } from '../../api/types';

export const MAX_MAIN_SESSION_EVENTS = 2000;

export interface MainSessionActivityState {
  sessions: AgentSessionSummary[];
  eventsBySession: Record<string, AgentEvent[]>;
  selectedSessionId: string;
  setSessions: (sessions: readonly AgentSessionSummary[]) => void;
  setSessionEvents: (sessionId: string, events: readonly AgentEvent[]) => void;
  setSelectedSessionId: (sessionId: string) => void;
}

function normalizeSessionId(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeSessions(value: readonly AgentSessionSummary[]): AgentSessionSummary[] {
  return Array.isArray(value) ? value.slice() : [];
}

function normalizeSessionEvents(value: readonly AgentEvent[]): AgentEvent[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-MAX_MAIN_SESSION_EVENTS);
}

export const useMainSessionActivityStore = create<MainSessionActivityState>((set) => ({
  sessions: [],
  eventsBySession: {},
  selectedSessionId: '',
  setSessions: (sessions) => {
    set({ sessions: normalizeSessions(sessions) });
  },
  setSessionEvents: (sessionId, events) => {
    const normalizedId = normalizeSessionId(sessionId);
    if (!normalizedId) return;
    const nextEvents = normalizeSessionEvents(events);
    set((state) => ({
      eventsBySession: {
        ...state.eventsBySession,
        [normalizedId]: nextEvents
      }
    }));
  },
  setSelectedSessionId: (sessionId) => {
    set({ selectedSessionId: normalizeSessionId(sessionId) });
  }
}));
