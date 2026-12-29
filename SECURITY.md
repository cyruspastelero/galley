# Security

Galley serves a folder of your documents on localhost, so a bug in it could expose them. Please report problems
privately through **Security > Report a vulnerability** on GitHub instead of opening an issue.

What Galley is meant to guarantee:

- It listens on 127.0.0.1 only, and refuses requests from other websites and other host names.
- Another account on the same computer cannot read your docs or publish as you. Only a browser opened with the link Galley
  prints gets in, and that link stops working when Galley stops. Do not share it.
- It shows and publishes only files from the folder you opened. Symlinks that lead outside, or to a hidden file, are
  refused. Its own files are the page links in `~/.config/galley`, and the trash and the old versions
  of docs in `.galley`.
- A docs folder from somebody else cannot turn the history against you. Galley follows no link in `.galley/history`, and
  deletes only files there that have the names it gives. Only your account can read the versions it writes. It uses a history
  above the folder you opened only when that belongs to your account and no other account can write there.
- One hostile doc cannot stop the app. A doc that takes too long to format is shown as plain text,
  and is never published that way.
- A document cannot run script in the app, whoever wrote it.
- It contacts no other machine, except Atlassian when you connect, publish, import or push.
- It deletes a Confluence page only if you created it, in your own personal space, and you approved the plan that names it.
  The page goes to that space's trash.
- Your API token stays in the macOS Keychain, or in the environment variables you set. It is sent only to Atlassian.

Dependencies are locked in `pnpm-lock.yaml`, checked with `pnpm audit` on every push, and watched by GitHub's alerts. In this
repository one package is moved to a fixed version that Atlassian's schema doesn't ask for yet: `pnpm-workspace.yaml` says
which and why. An npm install of Galley would still bring the old one, which Galley never loads.

Other programs running under your own account can read the same files and may be able to use the saved token.
An agent that runs commands can also pass `--overwrite` or `--apply` itself: only its instructions tell it to ask you. Galley does not
try to stop either.
