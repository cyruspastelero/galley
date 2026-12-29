# Security

Galley serves a folder of your documents on localhost, so a bug in it could expose them. Please report problems
privately through **Security > Report a vulnerability** on GitHub instead of opening an issue.

What Galley is meant to guarantee:

- It listens on 127.0.0.1 only, and refuses requests from other websites and other host names.
- To let a browser read your docs, Galley opens a private file that only your account can read. Its key expires when Galley
  stops. Keep that file private. Links from `galley link` and the library contain no key and work only in a browser you've
  already opened with Galley.
- It shows and publishes only files from the folder you opened. Symlinks that lead outside, or to a hidden file, are
  refused. Galley keeps page links and local app settings in `~/.config/galley`. The trash and old versions
  of docs are in `.galley`.
- Live edits are self-reported. The local `live.json` file stores a report ID, agent name, absolute file path,
  line and expiry time. Entries expire after two minutes and drop out of the file on the next write. Only
  an authorized tab for the matching folder receives reports, with relative paths and no report IDs.
- A docs folder from somebody else cannot turn the history against you. Galley follows no link in `.galley/history`, and
  deletes only files there that have the names it gives. Only your account can read the versions it writes. It uses a history
  above the folder you opened only when that belongs to your account and no other account can write there.
- One hostile doc cannot stop the app. A doc that takes too long to format is shown as plain text,
  and is never published that way.
- A document cannot run script in the app, whoever wrote it.
- Galley contacts Atlassian when you connect, read pages, sync, publish, push or replace a page.
- A push can move a page to the trash only if you created it in your personal space and approved the plan that names it.
  Replace has one exception for a page someone else created in your personal space. You must separately approve moving
  that original to the trash. Galley checks the space, the original creator and your new page before it does so.
- Your API token stays in the macOS Keychain, or in the environment variables you set. It is sent only to Atlassian.

Dependencies are locked in `pnpm-lock.yaml` and watched by GitHub's alerts. CI runs `pnpm audit --prod`. The development
override in `pnpm-workspace.yaml` pins a patched version of ProseMirror View. Galley bundles the schema it uses to
convert documents, so installing the package no longer installs Atlassian’s editor dependencies.

Other programs running under your own account can read the same files and may be able to use the saved token.
An agent that runs commands can also pass `--overwrite` or `--apply` itself: only its instructions tell it to ask you. Galley does not
try to stop either.
