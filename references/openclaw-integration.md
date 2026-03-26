# OpenClaw Integration Notes

This skill is CLI-first. For OpenClaw (or similar agent runtimes), bind each step to a shell tool call.

## Deployment Assumption (This Project)

- Docker only exposes frontend port (default `8008`)
- Backend APIs are accessed through same host `/api/*` via Nginx
- End users should provide project URL only, not internal backend port

## Recommended Tool Wrappers

### `cloudsaver_login`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs login \
  --base-url "${CLOUDSAVER_BASE_URL}" \
  --api-prefix "${CLOUDSAVER_API_PREFIX:-/api}" \
  --username "${CLOUDSAVER_USERNAME}" \
  --password "${CLOUDSAVER_PASSWORD}"
```

### `cloudsaver_search`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs search \
  --keyword "${keyword}"
```

### `cloudsaver_search_links`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs search-links
```

### `cloudsaver_select_search_link`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs select-search-link \
  --candidate-index "${candidate_index}"
```

### `cloudsaver_validate_search_links`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs validate-search-links \
  --max-links "${max_links}"
```

### `cloudsaver_browse_folders`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs folders-browse \
  --cloud "${cloud}" \
  --action "${action}" \
  --child-index "${child_index}"
```

`action` in: `init|open|back|current|root`.

### `cloudsaver_set_default_folder`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs set-default-folder \
  --cloud "${cloud}" \
  --from-browse
```

### `cloudsaver_browse_share`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs share-browse \
  --action "${action}" \
  --child-index "${child_index}"
```

### `cloudsaver_select_share_items`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs share-select \
  --item-indexes "${item_indexes}"
```

### `cloudsaver_list_push_plugins`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs list-push-plugins \
  --cloud "${cloud}"
```

### `cloudsaver_transfer`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs transfer \
  --folder-id "${folder_id}" \
  --use-share-selection
```

### `cloudsaver_transfer_direct`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs transfer --direct
```

### `cloudsaver_save_and_push`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs save-and-push \
  --folder-id "${folder_id}" \
  --use-share-selection \
  --push-plugin-id "${plugin_id}"
```

### `cloudsaver_push_last_transfer`

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs push-last-transfer \
  --push-plugin-id "${plugin_id}"
```

## Runtime Contract

- Input: plain parameters from agent planner.
- Output: JSON only.
- Error: JSON with `ok=false`, `error`, `detail`.
- `cs` alias: treat `cs` as `cloudsaver`.

## User-Facing Prompt Contract (Required)

For non-technical users, ask in natural language only.

- Ask for: project URL (frontend URL), login account, login password.
- Do not ask user to provide env var names (`CLOUDSAVER_*` / `CS_*`).
- Do not ask backend internal port (`8009`) in Docker deployment.

Recommended prompts:

- `请提供 CloudSaver 部署地址（例如 https://xxx.com）`
- `请提供登录账号`
- `请提供登录密码`

Prefer these response views for user-facing prompts:

- Search: `resourceView`, `candidateView`
- Folder browse: `folderView`
- Share browse/info: `itemView`
- Share selection/save result: `selectedView`

Required visible markers for each option:

- Resource/file/folder name (`resourceName`, `fileName`, `folderName`)
- Item type (`itemType`: `file` or `folder`)
- Cloud drive type (`cloudType` + `cloudTypeLabel`)

Directory-operation hint must always be explicit:

- `进入 <编号>` (open child directory)
- `选择 <编号>` (select current item)
- `选择当前目录` (save-folder scene)
- `返回上一级`

## Suggested Agent Flow

1. Parse user search text into main keyword (for search) and optional cloud keyword (`quark/115/123/tianyi`).
2. `cloudsaver_search` + `cloudsaver_search_links` once.
3. Default run `cloudsaver_validate_search_links`; filter out invalid/detectable links and unsupported cloud types.
4. If user specified cloud keyword, keep only matching cloud results.
5. Show numbered candidate list (`candidateIndex`, `resourceName`, `cloudTypeLabel`, `link`).
6. User picks candidate -> `cloudsaver_select_search_link`.
7. Default enter resource browse mode first:
- show root list (`cloudsaver_browse_share --action init`)
- show full directory tree under current share link (folders view)
- prompt with `进入 <编号>` / `选择 <编号>` / `返回上一级`
8. If user explicitly requests direct transfer, skip step 7.
9. Save folder browse (`cloudsaver_browse_folders`) with open/back until folder confirmed.
10. Save-folder prompt must include `进入 <编号>` / `选择 <编号>` / `选择当前目录` / `返回上一级`.
11. If this cloud has no default folder, ask whether to set current folder as default (`cloudsaver_set_default_folder`).
12. Push decision:
- always run `cloudsaver_list_push_plugins` after save folder is confirmed
- if plugins exist:
  - show numbered plugin list first
  - ask `仅转存` vs `转存并推送`
  - if push chosen, require plugin index selection from shown list
- if no plugin, use transfer-only
13. Execute transfer:
- transfer-only -> `cloudsaver_transfer` / `cloudsaver_transfer_direct`
- transfer+push in one step -> `cloudsaver_save_and_push`
- transfer first, push after confirmation -> `cloudsaver_push_last_transfer` (must reuse previous transfer context, do not re-search/reselect)

## Permission Notes

- `list-push-plugins` and `save-and-push` require admin account (`/plugins/*` is admin-protected).
- Default API prefix is `/api` (Docker + Nginx route).
- If directly calling backend service (without Nginx), set empty API prefix.
