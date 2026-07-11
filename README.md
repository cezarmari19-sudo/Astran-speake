# Astran Speak

Private, end-to-end encrypted messaging with no password-based accounts and no data collection.

## How it works

- **No traditional account.** Your identity is a 20-character randomly generated code (CSPRNG), created directly on your phone, plus an encryption key pair (X25519). None of this ever leaves the phone at registration, except the public key.
- **Zero-knowledge server.** The server never stores unencrypted messages, keeps no conversation history, and has no passwords to leak or crack. Messages are end-to-end encrypted (nacl.box / X25519 + XSalsa20-Poly1305) and delivered directly; if the recipient is offline, they sit in a queue temporarily, still encrypted, until delivery.
- **Public code, verifiable architecture.** Anyone can read the code in this repo and check exactly what the app does — not just what we claim it does.

## License

This project is licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)** — see the [`LICENSE`](./LICENSE) file.

In short, this means:
- You can use, study, modify, and redistribute this code, including commercially.
- **If you run a modified version as a service** (e.g. your own chat server based on this code, offered to other users), you are legally required to publish the complete source code of your version, under the same AGPL-3.0 license.
- You cannot take this code, turn it into a closed-source service, and sell it without giving back the source code.

## Name and visual identity

The names **"Astran"**, **"Astran Chat"**, **"Astran Speak"**, and the associated logos **are not covered by the AGPL-3.0 license** and remain the property of the original author.

If you fork or run a modified version of this project:
- You are **not allowed** to use the "Astran" name or the original logos for your version.
- You must change the visual identity (name, logo, icons) so your users can clearly distinguish your version from the original Astran app.
- The purpose of this rule is to prevent user confusion and impersonation of the original app — it does not in any way limit your rights over the code under AGPL-3.0.

## Support the project

Astran is free and ad-free. If you'd like to support development and server costs: https://ko-fi.com/astran8/tip