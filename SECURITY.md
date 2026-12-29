# Security

Galley serves a folder of your documents on localhost, so a bug in it could expose them. Please report problems
privately through [Report a vulnerability](https://github.com/cyruspastelero/galley/security/advisories/new).
Leave API tokens, private launcher links, real page content and personal file paths out of reports.

## Local access

- It listens on 127.0.0.1 only, and refuses requests from other websites and other host names.
- To let a browser read your docs, Galley opens a private file that only your account can read. Its key expires when Galley
  stops. Keep that file private. Links from `galley link` and the library contain no key and work only in a browser you've
  already opened with Galley.
- It shows and publishes only files from the folder you opened. Symlinks that lead outside, or to a hidden file, are
  refused. Galley stores settings, page links and original page blocks in `~/.config/galley` or
  `$XDG_CONFIG_HOME/galley`. The browser can keep unsaved drafts in session storage. The trash and old versions
  of docs live in `.galley` in the docs folder.
- Live edits are self-reported. The local `live.json` file stores a report ID, agent name, absolute file path,
  line and expiry time. Entries expire after two minutes and drop out of the file on the next write. Only
  an authorized tab for the matching folder receives reports, with relative paths and no report IDs.
- A docs folder from somebody else cannot turn the history against you. Galley follows no link in `.galley/history`, and
  deletes only files there that have the names it gives. Only your account can read the versions it writes. It uses a history
  above the folder you opened only when that belongs to your account and no other account can write there.
- One hostile doc cannot stop the app. A doc that takes too long to format is shown as plain text,
  and is never published that way.
- A document cannot run script in the app, whoever wrote it.
## Confluence

- Galley contacts Atlassian when you connect, read or compare pages, sync, publish, push or replace a page.
- **Bulk update originals** starts with a local folder scan. It can update shared pages you can edit through
  verified source links. It checks the source account, file, pictures and page version for each selected update.
  A conflict or potential content loss requires individual review. **Bulk sync** is limited to the personal space.
- A push can move a page to the trash only if you created it in your personal space and approved the plan that names it.
  Replace has one exception for a page someone else created in your personal space. You must separately approve moving
  that original to the trash. Galley checks the space, the original creator and your new page before it does so.
- Galley stores the API token in the macOS Keychain or reads it from your environment. It sends the token only
  to Atlassian. Browser, clipboard and Keychain helpers do not inherit Galley's Confluence environment variables.

## Before sharing

Imported pages, images and attachments are ordinary files in your workspace. Keep private imports outside public
repositories. Review the files Git already tracks and any sharing or backup settings for that folder. Ignore rules
for newly created history and trash do not remove files from commits.

Dependencies are locked in `pnpm-lock.yaml` and watched by GitHub's alerts. CI runs `pnpm audit --prod`. The development
override in `pnpm-workspace.yaml` pins a patched version of ProseMirror View. Galley bundles the schema it uses to
convert documents, so installing the package no longer installs Atlassian’s editor dependencies.

Other programs running under your own account can read the same files and may be able to use the saved token.
An agent that runs commands can also pass `--overwrite` or `--apply` itself. Limit its permissions and tell it
when it should stop for review.
