// Generates src/types/database.types.ts from a LOCAL throwaway Postgres built from
// supabase/tests/local/000_supabase_stub.sql + supabase/migrations. Read-only; never
// point it at Supabase. Connection comes from PGHOST, PGPORT, PGUSER, PGDATABASE.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";

const query = (sql) =>
  JSON.parse(
    execFileSync("psql", ["-XtAc", `select coalesce(json_agg(q), '[]') from (${sql}) q`], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    }),
  );

const NUMBERS = new Set(["int2", "int4", "int8", "float4", "float8", "numeric"]);
const STRINGS = new Set([
  "text", "varchar", "bpchar", "uuid", "citext", "name", "date", "time", "timetz",
  "timestamp", "timestamptz", "interval", "inet", "cidr", "bytea",
]);

const types = new Map(
  query(`select t.oid::int as oid, t.typname as name, t.typtype as kind, t.typelem::int as elem,
    t.typcategory as category, t.typrelid::int as relid from pg_type t`).map((t) => [t.oid, t]),
);
const relations = query(`select c.oid::int as oid, c.relname as name, c.relkind as kind from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r','p','v','m') order by c.relname`);
// An empty or wrong database must not silently replace the committed types.
if (relations.length === 0) {
  throw new Error("No tables found in schema public. Is PGDATABASE the migrated database?");
}
const columns = query(`select a.attrelid::int as rel, a.attname as name, a.atttypid::int as type,
  a.attnotnull as notnull, a.atthasdef or a.attidentity <> '' as hasdef,
  a.attgenerated <> '' or a.attidentity = 'a' as readonly
  from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and a.attnum > 0 and not a.attisdropped order by a.attrelid, a.attname`);
const foreignKeys = query(`select k.conname as name, k.conrelid::int as rel, f.relname as target,
  (select json_agg(a.attname order by u.i) from unnest(k.conkey) with ordinality u(n, i)
    join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.n) as columns,
  (select json_agg(a.attname order by u.i) from unnest(k.confkey) with ordinality u(n, i)
    join pg_attribute a on a.attrelid = k.confrelid and a.attnum = u.n) as refs,
  exists(select 1 from pg_index i where i.indrelid = k.conrelid and i.indisunique and i.indpred is null
    and i.indkey::int2[] @> k.conkey and k.conkey @> i.indkey::int2[]) as onetoone
  from pg_constraint k join pg_class f on f.oid = k.confrelid join pg_namespace n on n.oid = f.relnamespace
  where k.contype = 'f' and n.nspname = 'public' order by k.conname`);
const functions = query(`select p.proname as name, p.prorettype::int as ret, p.proretset as isset,
  p.pronargdefaults as defaults, p.proargnames as names, p.proargmodes as modes,
  p.proargtypes::oid[]::int[] as intypes, p.proallargtypes::int[] as alltypes
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
  order by p.proname`);

function tsType(oid) {
  const t = types.get(oid);
  if (!t) return "unknown";
  if (t.category === "A") return `${tsType(t.elem)}[]`;
  if (NUMBERS.has(t.name)) return "number";
  if (STRINGS.has(t.name)) return "string";
  if (t.name === "bool") return "boolean";
  if (t.name === "json" || t.name === "jsonb") return "Json";
  if (t.name === "void") return "undefined";
  if (t.kind === "c" && relations.some((r) => r.oid === t.relid)) {
    return `Database["public"]["Tables"]["${types.get(oid).name}"]["Row"]`;
  }
  return "unknown";
}

const object = (fields, pad) =>
  fields.length ? `{\n${fields.map((f) => `${pad}  ${f}`).join("\n")}\n${pad}}` : "Record<never, never>";

function relation(r) {
  const cols = columns.filter((c) => c.rel === r.oid);
  const value = (c) => `${tsType(c.type)}${c.notnull ? "" : " | null"}`;
  const row = object(cols.map((c) => `${c.name}: ${value(c)};`), "        ");
  const insert = object(
    cols.map((c) =>
      c.readonly ? `${c.name}?: never;` : `${c.name}${c.notnull && !c.hasdef ? "" : "?"}: ${value(c)};`,
    ),
    "        ",
  );
  const update = object(
    cols.map((c) => (c.readonly ? `${c.name}?: never;` : `${c.name}?: ${value(c)};`)),
    "        ",
  );
  const rels = foreignKeys
    .filter((k) => k.rel === r.oid)
    .map(
      (k) =>
        `          { foreignKeyName: "${k.name}"; columns: ${JSON.stringify(k.columns)}; isOneToOne: ${k.onetoone}; referencedRelation: "${k.target}"; referencedColumns: ${JSON.stringify(k.refs)} },`,
    );
  const relationships = rels.length ? `[\n${rels.join("\n")}\n        ]` : "[]";
  const writes = r.kind === "r" || r.kind === "p" ? `\n        Insert: ${insert};\n        Update: ${update};` : "";
  return `      ${r.name}: {\n        Row: ${row};${writes}\n        Relationships: ${relationships};\n      };`;
}

function signature(f) {
  const modes = f.modes ?? f.intypes.map(() => "i");
  const all = f.alltypes ?? f.intypes;
  const args = all.map((type, i) => ({ type, mode: modes[i], name: f.names?.[i] || `arg${i}` }));
  const inputs = args.filter((a) => a.mode === "i" || a.mode === "b");
  const outputs = args.filter((a) => a.mode === "o" || a.mode === "b" || a.mode === "t");
  const argType = inputs.length
    ? `{ ${inputs
        .map((a, i) => `${a.name}${i >= inputs.length - f.defaults ? "?" : ""}: ${tsType(a.type)}`)
        .join("; ")} }`
    : "Record<PropertyKey, never>";
  let returns = outputs.length
    ? `{ ${outputs.map((a) => `${a.name}: ${tsType(a.type)}`).join("; ")} }`
    : tsType(f.ret);
  if (f.isset) returns = `${returns}[]`;
  return `{ Args: ${argType}; Returns: ${returns} }`;
}

const byName = Map.groupBy(functions, (f) => f.name);
const fnLines = [...byName].map(
  ([name, overloads]) => `      ${name}: ${overloads.map(signature).join(" | ")};`,
);
const section = (lines) => (lines.length ? `{\n${lines.join("\n")}\n    }` : "Record<never, never>");

const output = `// GENERATED by scripts/gen-db-types.mjs from supabase/migrations applied to a local
// throwaway Postgres. NOT generated from the live Supabase project. Do not edit by hand.
// Function result nullability is not recorded by Postgres, so treat RPC results with care.

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
  public: {
    Tables: ${section(relations.filter((r) => r.kind === "r" || r.kind === "p").map(relation))};
    Views: ${section(relations.filter((r) => r.kind === "v" || r.kind === "m").map(relation))};
    Functions: ${section(fnLines)};
    Enums: Record<never, never>;
    CompositeTypes: Record<never, never>;
  };
};
`;

mkdirSync("src/types", { recursive: true });
writeFileSync("src/types/database.types.ts", output);
console.log(`tables/views: ${relations.length}, functions: ${byName.size}`);
