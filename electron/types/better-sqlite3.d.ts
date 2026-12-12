declare module 'better-sqlite3' {
  interface Statement {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): void;
  }

  interface DatabaseType {
    new (path: string): DatabaseType;
    exec(sql: string): void;
    prepare(sql: string): Statement;
    close(): void;
  }

  const Database: DatabaseType;
  export = Database;
}
