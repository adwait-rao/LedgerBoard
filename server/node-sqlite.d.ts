declare module 'node:sqlite' {
  export interface StatementResultingChanges {
    changes: number | bigint;
    lastInsertRowid: number | bigint;
  }

  export class StatementSync {
    get(...params: Array<string | number | bigint | Uint8Array | null>): Record<string, unknown> | undefined;
    all(...params: Array<string | number | bigint | Uint8Array | null>): Array<Record<string, unknown>>;
    run(...params: Array<string | number | bigint | Uint8Array | null>): StatementResultingChanges;
  }

  export class DatabaseSync {
    constructor(location: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}
