# SQL Node V1 vs V2 Policy

**Scope:** this policy governs authoring on a local COA project (the files on disk) — `data.yml`, `nodeTypes/`, and the contents of `nodes/`. It does not change how the workspace API tools (`create_workspace_node_from_*`, `update_workspace_node`, etc.) behave.

> **V2 status as of COA 7.35:** supported. The two biggest historical risks — config not round-tripping with SQL annotations, and `UNION ALL` getting silently dropped from the body — have been fixed (CD-16972, CD-16981 follow-up). Two rough edges remain (see below). Earlier versions of this policy required an `v2Acknowledged: true` flag on `coa_create` / `coa_run` / `coa_plan`; that flag has been removed. A `V2_DETECTED` preflight warning still attaches to results so agents can surface the remaining gotchas.

**Default authoring rule.** Match the shape of the existing project. If the project is V1, stay V1. If it's V2, stay V2. Do not convert in either direction unless the user explicitly asks ("convert to V2", "rewrite as .sql nodes", "use fileVersion: 2", etc.). "Make it modern" or "make it faster" is not explicit.

## Detecting the Current Project Shape

Before writing or editing anything in a COA project, read:

1. **`data.yml`** — `fileVersion: 1` means a V1 project shape. `fileVersion: 3` is the current V2-capable shape (per the CLI's Getting Started guide).
2. **`nodeTypes/*/definition.yml`** — `fileVersion: 1` is a V1 node type. `fileVersion: 2` is a V2 node type (DDL/DML templates in sibling `create.sql.j2` / `run.sql.j2` files).
3. **`nodes/`** — `.yml` files are V1 nodes, `.sql` files are V2 nodes. Mixed is allowed; the node type's `fileVersion` decides which kind of `nodes/` file each one corresponds to.

Match the shape that already exists. If everything is `.yml` with V1 node types, stay V1.

## When the User Explicitly Asks For V2

Treat it as an explicit ask only when the user literally says V2, `.sql` nodes, `fileVersion: 2`, SQL transformation nodes, or similar.

There is no longer an "alpha warning" requirement before starting V2 work — but you SHOULD still surface the two remaining rough edges (below) so the user knows what to look for when validating output. Once the user is aware, proceed.

### Step 1 — confirm the project is V2-capable

`data.yml` must have `fileVersion: 3`. If it does not, stop and confirm with the user that they want this project migrated before touching it.

If the project uses the simplified per-repo location mapping (`workspace.yml`, singular — CD-17008, shipped in 7.35), prefer it over `workspaces.yml` for local development. Schema:

```yaml
locations:
  SRC:
    database: <db>
    schema: <schema>
  TGT:
    database: <db>
    schema: <schema>
```

`workspaces.yml` (plural) still exists for multi-workspace cloud profiles; the two are independent.

### Step 2 — create a V2 node type

V2 `.sql` nodes need a V2 node type to compile. Directory name pattern: `<DisplayName>-<UUID>/`. The UUID must match what Coalesce UI would generate (use `randomUUID()`; do not invent). Three files go inside:

**`definition.yml`** (excerpt — `fileVersion: 2` is mandatory):

```yaml
fileVersion: 2
id: <uuid>
isDisabled: false
metadata:
  defaultStorageLocation: null
  error: null
  nodeMetadataSpec: |-
    capitalized: Stage
    short: STG
    plural: Stages
    tagColor: '#2EB67D'
    config:
    - groupName: Options
      items:
      - type: materializationSelector
        default: table
        options: [table, view]
      - displayName: Insert Strategy
        attributeName: insertStrategy
        type: dropdownSelector
        default: INSERT
        options: [INSERT, MERGE]
        isRequired: false
      - displayName: Truncate Before
        attributeName: truncateBefore
        type: toggleButton
        default: true
name: <DisplayName>
type: NodeType
```

**`create.sql.j2`** — DDL template (CREATE TABLE / CREATE VIEW). See `coalesce://coa/describe/node-types` for the full template-variable reference. V2 templates must use CTAS (`CREATE TABLE ... AS SELECT`) because `col.dataType` is `UNKNOWN` for V2.

**`run.sql.j2`** — DML template (INSERT / MERGE / view refresh). Same reference applies. Conditional template logic on config (`{% if config.truncateBefore %}...{% endif %}`) is now bidirectional with `.sql` annotations (CD-16972) — see Step 3.

Ask the user which materialization/insertStrategy defaults they want before writing the files — the templates hard-code behaviour.

### Step 3 — write the `.sql` transformation node

`.sql` files live in `nodes/` and follow the filename pattern `<LOCATION>-<NAME>.sql`. The `<LOCATION>` prefix must be a name in `locations.yml`. The `<NAME>` becomes the node name. Required header annotations:

```sql
@id("<uuid>")                       -- one per node, generate with randomUUID()
@nodeType("<v2-node-type-uuid>")    -- must match a definition.yml id from nodeTypes/
```

Then the SELECT. Hard rules:

- **`ref()` uses single quotes only**: `{{ ref('SRC', 'CUSTOMER') }}`. Double-quoted `ref("SRC", "CUSTOMER")` parsed successfully in older COA but silently dropped the dependency. Platform now accepts double quotes (CD-16981) but the convention stays single-quoted; do not switch. The MCP preflight still flags double-quoted refs as an error.
- **Config via annotation (bidirectional sync, CD-16972)**: annotations like `@truncateBefore(false)` or `@hashColumns("COL", "SHA256")` flow into `config.<attribute>` in the template. Verified end-to-end on 7.35: `@truncateBefore(false)` on a node whose `run.sql.j2` reads `{% if config.truncateBefore %}TRUNCATE ...{% endif %}` correctly produces no TRUNCATE in the rendered SQL. The reverse direction (UI config changes write annotations back into the `.sql` file) is also supported. Annotations whose values equal the spec default are omitted to keep the SQL clean.
- **`UNION ALL` works** (fixed in 7.35): a body containing `... UNION ALL SELECT ...` now renders both branches end-to-end. The legacy "use insertStrategy config instead" workaround is no longer required.

### Step 4 — verify before executing

Always:

```bash
coa validate                                              # structural checks
coa create --include "{ <NODE_NAME> }" --dry-run --verbose
```

Two rough edges to watch for explicitly:

1. **`coa validate` column-reference false positive on V2 nodes.** When a V2 stage has aliased columns (e.g., `UPPER("COUNTRY_NAME") AS COUNTRY_NAME_UPPER`), the Column References scanner reports "missing source columns" for them. Non-blocking: `coa create --dry-run` renders the SQL correctly, and `coa_create` / `coa_run` execute fine. Tell the user "this is a known false positive on V2 — the columns resolve correctly at compile time" rather than rewriting the SELECT to make the scanner happy.

2. **Parse errors in the SELECT produce zero-column DDL with no warning.** If `coa create --dry-run --verbose` prints `CREATE TABLE ... AS SELECT WHERE 1=0` (an empty SELECT clause, just a WHERE), the body has a parse error somewhere upstream. The dry-run reports "passed" anyway. Always read the rendered DDL — never trust the pass/fail counter alone for V2.

## Anti-Patterns

- Converting an existing V1 project to V2 without being asked.
- Creating a V2 node type "to match" a project that currently has no V2 nodes.
- Rewriting a `.yml` node as `.sql` without being asked.
- Authoring a `.sql` node without first checking that a V2 node type exists for it to reference.
- Guessing UUIDs for `id` / `nodeType` annotations instead of generating them.
- "Fixing" V2 validate false positives by rewriting SELECTs (see Step 4, item 1).
- Trusting the dry-run pass/fail counter without scanning the rendered DDL (see Step 4, item 2).

## Authoritative References

- `coalesce://coa/describe/sql-format` — the full annotation list and examples.
- `coalesce://coa/describe/node-types` — node-type authoring, template variables, CTAS pattern.
- `coalesce://coa/describe/structure` — directory layout.
- `coalesce://coa/describe/schema/workspace` — per-repo `workspace.yml` (singular) schema (CD-17008).
- Coalesce Getting Started with the COA CLI (internal Notion) — the canonical walkthrough this policy mirrors.
