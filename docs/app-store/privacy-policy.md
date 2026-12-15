# Roundhouse AI privacy policy

Last updated: 15 December 2026

Roundhouse AI is the iPhone and iPad app for Roundhouse, an open source companion for Claude Code on a Mac. This
policy covers the app.

## The short version

The developer of Roundhouse AI collects no data. There is no account, no analytics, no advertising and no tracking.
The app talks only to your own Mac, and, if you choose, through an end-to-end encrypted relay.

## What the app sends, and where

- **To your own Mac.** Your messages, dictated text, photos you attach, your answers to approval requests and the
  settings you change go to the Roundhouse bridge running on your Mac, at the address you enter or pair. So does the
  token Apple gives the app for notifications, so that your Mac can notify you. What your Mac then does with them
  (for example, sending your messages to Claude Code and the AI service it uses) is governed by the software you run
  there and its own terms.
- **Through a relay, only if you pair one.** When your Mac cannot be reached directly, the app can talk to it through a
  relay chosen by your Mac's settings: by default the public ntfy.sh service, or a relay you run yourself. Every
  message is encrypted on your devices before it leaves them; the relay cannot read it. The relay can see that
  encrypted messages pass, their size and timing, and the IP addresses of your devices.
- **Speech.** Dictation uses Apple's speech recognition, on the device where it can. When it cannot, Apple's speech
  service handles it under Apple's privacy policy. If your Mac offers it, the recording is also sent to your Mac for a
  second, more accurate pass.

The developer receives none of this.

## What stays on your device

The address and access token for each Mac, the relay pairing keys, your settings, drafts and a cache of pictures.
Approvals are signed with a key kept in your device's Secure Enclave, behind Face ID; it never leaves the device, and
Face ID data never reaches the app.

## Permissions the app asks for

- **Camera:** to take a photo to attach to a message, and to scan your Mac's pairing code.
- **Microphone and speech recognition:** for dictation, only while you are dictating.
- **Face ID:** before your device allows a command for Claude.
- **Local network:** to reach your Mac on your network.
- **Notifications:** so your Mac can tell you when Claude needs you.

Each can be turned off in iOS Settings.

## Children

The app is a developer tool and is not directed at children.

## Deleting your data

Delete the app to remove everything it stored on your device. To remove a device from your Mac, use **Forget** in the
board's Settings on the Mac. The data on your Mac is yours to keep or delete.

## Changes and contact

Changes to this policy are made in this file, and its history is public in the repository. Questions: open an issue
at <https://github.com/joshcough/roundhouse/issues>.
