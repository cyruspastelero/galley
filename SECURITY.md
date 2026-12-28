# Security

Galley serves a folder of your documents on localhost, so a bug in it could expose them. Please report problems
privately through **Security > Report a vulnerability** on GitHub instead of opening an issue.

What Galley is meant to guarantee:

- It listens on 127.0.0.1 only, and refuses requests from other websites and other host names.
- Another account on the same computer cannot read your docs or publish as you. Only a browser opened with the link Galley
  prints gets in, and that link stops working when Galley stops. Do not share it.
- It reads and writes only inside the folder you opened. Symlinks that lead outside are refused.
- A document cannot run script in the app, whoever wrote it.
- It contacts no other machine, except Atlassian when you connect or publish to Confluence.
- Your API token stays in the macOS Keychain, or in the environment variables you set. It is sent only to Atlassian.

Other programs running under your own account can read the same files, and Galley does not try to stop them.
