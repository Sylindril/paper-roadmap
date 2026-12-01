export type Kind = 'paper' | 'blog';
export type Status = 'queued' | 'reading' | 'done';
export type Effect = 'added' | 'reading' | 'done' | 'undone';

/** One link on the roadmap. Only links + light metadata — never the paper itself. */
export interface Item {
  id: string;
  url: string;
  kind: Kind;
  arxivId?: string;
  title: string;
  titleEdited?: boolean;
  authors?: string;
  summary?: string;
  image?: string;
  site?: string;
  published?: string;
  previewed?: boolean;
  status: Status;
  /** null → Backlog */
  dayId: string | null;
  order: number;
  addedAt: number;
  startedAt?: number;
  doneAt?: number;
  imported?: boolean;
  updatedAt: number;
  deleted?: boolean;
  /** Split reading: extra parts point at the original card (part 1) via groupId. */
  groupId?: string;
  part?: number;
  /** e.g. "§1–3" — what this part covers */
  partNote?: string;
}

export interface Day {
  id: string; // "d-YYYY-MM-DD"
  date: string; // YYYY-MM-DD
  goal: string;
  updatedAt: number;
  deleted?: boolean;
}

/** Written by the backend after it talks to alphaXiv / the doc. */
export interface Flags {
  alphaxiv?: string; // want | reading | completed | error | n/a
  alphaxivError?: string;
  doc?: string; // added | exists | checked | unchecked | notfound | error
  docError?: string;
  at?: number;
}

export interface Data {
  items: Record<string, Item>;
  days: Record<string, Day>;
  flags: Record<string, Flags>;
}

export interface Meta {
  title?: string;
  authors?: string;
  summary?: string;
  image?: string;
  site?: string;
  published?: string;
}
