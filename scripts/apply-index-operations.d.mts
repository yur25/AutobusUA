import type { Client } from "pg";

export interface IndexOperation {
    name: string;
    unique: boolean;
    sql: string;
}

export function loadIndexOperations(): Promise<IndexOperation[]>;
export function applyIndexOperation(
    client: Pick<Client, "query">,
    operation: IndexOperation,
): Promise<"already-valid" | "created">;
