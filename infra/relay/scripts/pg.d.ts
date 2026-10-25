declare module "pg" {
  export class Client {
    constructor(config: {
      readonly connectionString: string;
      readonly ssl?: { readonly rejectUnauthorized: boolean };
    });
    connect(): Promise<void>;
    query<Row extends Record<string, unknown> = Record<string, unknown>>(
      sql: string,
      params?: readonly unknown[],
    ): Promise<{ readonly rows: ReadonlyArray<Row> }>;
    end(): Promise<void>;
  }
}
