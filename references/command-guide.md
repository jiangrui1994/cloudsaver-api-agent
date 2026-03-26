# Command Guide

## 1. User-Friendly Input Contract (Default)

When talking to end users, always collect these items with plain language:

- CloudSaver project URL (frontend access URL)
- Login account
- Login password

Recommended prompts:

- `请提供 CloudSaver 部署地址（例如 https://xxx.com）`
- `请提供登录账号`
- `请提供登录密码`

Do not ask users to input environment variable names by default.

## 2. Docker Deployment Routing (Required)

This project's Docker deployment exposes only frontend port (default `8008`) and proxies backend through Nginx:

- Frontend page: `http://host:8008/`
- API entry on same host: `http://host:8008/api/*`
- Internal backend `8009` is container-internal and should not be asked from end users.

## 3. Login Once + Persistent Session

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs login
```

Session file default:

```text
~/.cloudsaver-agent/session.json
```

The CLI persists token + credentials for automatic re-login.

## 4. Search Once, Reuse Context

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs search \
  --keyword "流浪地球"

node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs search-links
```

Search text handling recommendation:

- Main keyword for search: for example `周杰伦`
- Optional cloud keyword filter: `夸克/quark` `115/cloud115` `123/pan123` `天翼/tianyi`

Key output fields to display to user:

- `resourceView[]`: `resourceName`, `cloudTypes`, `cloudTypeLabels`
- `candidateView[]`: `candidateIndex`, `resourceName`, `cloudType`, `cloudTypeLabel`, `transferSupported`

Default filtering recommendation:

- Run validity detection after search:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs validate-search-links \
  --keyword "流浪地球" \
  --max-links 30
```

- Remove invalid detectable links.
- Remove unsupported transfer cloud types.
- If user gave cloud keyword, keep only that cloud type.

Pick one link as current context:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs select-search-link \
  --candidate-index 0
```

Show current selected context:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs current-resource
```

Notes:

- Reuses cached search by default.
- Use `--refresh-search` to force re-search.
- Do not re-search during later transfer flow unless user changes keyword.

## 5. Configure Default Save Folder (Per Cloud)

Browse level by level:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs folders-browse \
  --cloud quark \
  --action init

node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs folders-browse \
  --cloud quark \
  --action open \
  --child-index 0
```

Display `folderView[]` to user:

- `index`, `folderName`, `itemType`, `cloudType`, `cloudTypeLabel`, `cid`
- Prompt template must include:
- `进入 <编号>`（继续浏览）
- `选择 <编号>`（选该目录）
- `选择当前目录`
- `返回上一级`

Back to parent:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs folders-browse \
  --cloud quark \
  --action back
```

Set default folder from current browse location:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs set-default-folder \
  --cloud quark \
  --from-browse
```

Show/clear default folder:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs get-default-folder --cloud quark
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs clear-default-folder --cloud quark
```

## 6. Share Browse and Select Exact Files

Initialize browse from selected context (or pass `--share-url`):

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs share-browse --action init
```

Open folder / back:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs share-browse \
  --action open \
  --child-index 0

node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs share-browse --action back
```

Display `itemView[]` to user:

- `index`, `resourceName`, `fileName`, `folderName`, `itemType`, `cloudType`, `cloudTypeLabel`, `isFolder`, `fileId`
- Prompt template must include:
- `进入 <编号>`（仅目录可进入）
- `选择 <编号>`（选文件/文件夹）
- `返回上一级`

Recommended default interaction after candidate selection:

- First show share root list (`share-browse --action init`)
- Then show expanded folder tree under current share link (for quick folder picking)
- Tell user both modes are available:
- `可在根目录列表中输入进入/选择，也可在目录树中直接选目标目录`

Select exact files/folders in current share directory:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs share-select \
  --item-indexes 0,2
```

Selection confirmation should use `selectedView[]` (same readable fields as `itemView`).

## 7. Save Workflow

Save using `share-select` result:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs transfer \
  --folder-id "123456" \
  --use-share-selection
```

Direct save (requires configured default folder, no root fallback):

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs transfer --direct
```

## 8. Save then Push

List enabled after-save plugins for current cloud:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs list-push-plugins
```

Required interaction when plugin list is not empty:

- Show plugin list first (index + id + name + description + cloud type)
- Ask user to choose execution mode: `仅转存` or `转存并推送`
- If user chooses push, require plugin index selection
- Do not skip this question

Save and push:

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs save-and-push \
  --use-share-selection \
  --folder-id "123456" \
  --push-plugin-id 1
```

Post-save push (reuse previous transfer context only):

```bash
node .codex/skills/cloudsaver-api-agent/scripts/cloudsaver-api.mjs push-last-transfer \
  --push-plugin-id 1
```

Hard constraints for post-save push:

- Must reuse previous transfer context (`shareCode/shareUrl/selectedItems/folderId/folderPath`).
- Must not run search/share-select/folder-select again in push step.
- Must not pass a plugin id outside `list-push-plugins` result for current cloud.

Notes:

- `/plugins/list` and `/plugins/run` require admin role.
- Push payload already includes fields aligned with frontend built-ins (`title`, `shareUrl`, `shareTitle`, `savePath`, `saveFid`, `shareFid`, etc.).

## 9. Cloud Type Aliases

- `quark` -> `/quark/*`
- `cloud115` / `pan115` -> `/cloud115/*`
- `pan123` -> `/pan123/*`
- `tianyi` / `cloud189` -> `/tianyi/*`

## 10. Auto Re-Login Behavior

- If local token is near expiration, CLI re-logins before request.
- If backend returns `401`, CLI re-logins and retries once.
- If retry still fails, CLI exits with JSON error.

## 11. Environment Variables (Developer Optional)

```bash
export CLOUDSAVER_BASE_URL="http://127.0.0.1:8008"
export CLOUDSAVER_API_PREFIX="/api"
export CLOUDSAVER_USERNAME="your_user"
export CLOUDSAVER_PASSWORD="your_password"
```

`cs` alias is also supported:

```bash
export CS_BASE_URL="http://127.0.0.1:8008"
export CS_API_PREFIX="/api"
export CS_USERNAME="your_user"
export CS_PASSWORD="your_password"
```

If directly calling backend service (without Nginx reverse proxy), set empty API prefix:

```bash
export CLOUDSAVER_API_PREFIX=""
```
