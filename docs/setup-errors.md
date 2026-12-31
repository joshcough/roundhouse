# Every error the set-up can show

Made from `SetUpError` by `SetUpErrorTests`; do not edit it here. After a change: `cd swift && SETUP_ERRORS_WRITE=1 swift test --filter SetUpErrorTests`.

“Next” is the button that does the next thing; none: it goes on by itself, or the words say all of it.

## The Mac this app is on

| When | What it says | Next | In the code |
|---|---|---|---|
| “Use this Mac” was pressed, and Roundhouse stopped just then | Roundhouse on this Mac stopped answering just now. This page keeps looking: as soon as it is back, “Use this Mac” works again. Not back after a minute? Press “Look for Roundhouse again”. | Look for Roundhouse again | `thisMacSilent` |
| This Mac is connected, and Roundhouse is not running any more | Nothing is lost: it is still set up here. Roundhouse, the program it needs, is not running. Claude Code can start it: press “Copy the words for Claude Code” and paste them in Claude Code on this Mac. | Copy the words for Claude Code | `thisMacStopped` |
| An old Roundhouse or another program answers there | Roundhouse on this Mac is too old for this app, or another program runs where it should be. Claude Code can put it right: press “Copy the words for Claude Code” and paste them in Claude Code on this Mac. | Copy the words for Claude Code | `thisMacUnknown` |
| Roundhouse was set up without Claude for apps | Roundhouse runs on this Mac, but it does not let Claude answer apps yet. Claude Code can switch that on: press “Copy the words for Claude Code” and paste them in Claude Code on this Mac. | Copy the words for Claude Code | `thisMacClaudeOff` |
| “Look for Roundhouse again” found nothing | Roundhouse is still not running on this Mac. If you installed it before: it starts by itself when you log in, so restarting the Mac starts it too. | Look for Roundhouse again | `thisMacStillAbsent` |

## An address that was typed

| When | What it says | Next | In the code |
|---|---|---|---|
| No address, or one that is none, for a Mac | Type the address of your Mac first. Roundhouse shows it when it is set up, like http://192.168.1.20:8788. | Connect | `noAddress` |
| The same for an AI server | Type the address your computer shows, like http://192.168.1.20:1234. | Connect | `noAddress` |
| A word instead of an address (on a Mac) | Nothing answers at “hello”. An address looks like http://192.168.1.20:8788. Roundhouse shows it when it is set up: type that one. | Connect | `notAnAddress` |
| This very iPad or iPhone as the address of a Mac | 127.0.0.1 is this device itself, not your Mac. Ask Claude Code on your Mac: “Which address of Roundhouse do I type on my iPad or iPhone?” Type that one. | Connect | `ownDevice` |
| The same as the address of an AI server | 127.0.0.1 is this device itself. In LM Studio, turn on “Serve on Local Network”: it then shows an address that starts with 192.168 or 10. Type that one. | Connect | `ownDevice` |
| An address on the internet without https | An address outside your own network has to start with https://. Type it that way, then try again. | Connect | `needsHTTPS` |
| This Mac, at an address where nothing runs | No Roundhouse answers at 127.0.0.1:9999 on this Mac. Ask Claude Code on this Mac for the address of Roundhouse, then type it here. | Connect | `silentHere` |
| Another Mac that does not answer, asked from a Mac | No Roundhouse answers at 192.168.1.20:8788. Is that Mac on, with Roundhouse running, and on the same Wi-Fi as this one? If this Mac just asked about your local network, choose Allow and try again. | Connect | `silentMac` |
| A Mac that does not answer, asked from an iPad or iPhone | Nothing answers at 192.168.1.20:8788. Is Roundhouse running on that Mac, and is this device on the same Wi-Fi? If you were asked about your local network and said no, switch it on in Settings. Then try again. | Open Settings | `silentMac` |
| LM Studio or Ollama on this Mac, not switched on | Nothing answers at 127.0.0.1:1234 on this Mac. Is that program open here, with its server switched on? Then try again. | Connect | `silentServerHere` |
| An AI server that does not answer, asked from a Mac | Nothing answers at 192.168.1.20. Is the server switched on there, and is this device on the same Wi-Fi? If you were just asked about your local network, choose Allow and try again. | Connect | `silentServer` |
| The same from an iPad or iPhone | Nothing answers at 192.168.1.20. Is the server switched on there, and is this device on the same Wi-Fi? If you were asked about your local network and said no, switch it on in Settings. Then try again. | Open Settings | `silentServer` |
| Another program answers there | There is a program at 192.168.1.20:8080, but it is not Roundhouse. Check the address: Roundhouse shows it when it is set up. | Connect | `noRoundhouseThere` |
| Another program answers there, and an AI server was meant | There is a program at that address, but it is no AI server. Check the address: the program shows it. | Connect | `noServerThere` |

## A password

| When | What it says | Next | In the code |
|---|---|---|---|
| Roundhouse on this Mac has a password | Type the password of Roundhouse to connect. It is not the one you log in to the Mac with. You don't know it? Ask Claude Code on this Mac: “What is the password of Roundhouse?” | Use this Mac | `wantsPassword` |
| Roundhouse on another Mac has one | Type the password of Roundhouse to connect. It is not the one you log in to the Mac with. You don't know it? Ask Claude Code on that Mac: “What is the password of Roundhouse?” | Use this password | `wantsPassword` |
| The computer in an app without Roundhouse has one | Type its password to connect. You don't know it? Whoever set up that computer does. | Use this password | `wantsPassword` |
| The AI server has one | Type its password to connect. | Connect | `wantsPassword` |
| The wrong one for this Mac | That password was not right. Type it again. It is not the one you log in to the Mac with. You don't know it? Ask Claude Code on this Mac: “What is the password of Roundhouse?” | Use this Mac | `wrongPassword` |
| The wrong one for another Mac | That password was not right. Type it again. It is not the one you log in to the Mac with. You don't know it? Ask Claude Code on that Mac: “What is the password of Roundhouse?” | Use this password | `wrongPassword` |
| The wrong one for the AI server | That password was not right. Type it again. You don't know it? The program on your computer shows it, where you switched its server on. | Connect | `wrongPassword` |

## An AI server that can not answer yet

| When | What it says | Next | In the code |
|---|---|---|---|
| It has no model that can talk | LM Studio is there, but it has no model that can talk yet. Load one there, then try again. | Connect | `noTalkingModel` |
| It has models, and none answers a test question | LM Studio is there, but none of its models answered a test question. Load another one there, then try again. | Connect | `noModelAnswered` |

## It was set up, and does not answer now

| When | What it says | Next | In the code |
|---|---|---|---|
| The Mac is off, asleep or not online | Nothing is lost: your Mac is still set up here. Check that it is on, awake and online. | Try again | `macAway` |
| The same in an app without Roundhouse | Nothing is lost: your computer is still set up here. Check that it is on, awake and online. | Try again | `macAway` |
| Roundhouse on this Mac answers with an error | Roundhouse is there, but something went wrong on it. Try again. If this stays, restart this Mac. | Try again | `macBroken` |
| Roundhouse on another Mac does | Your Mac is there, but something went wrong on it. Try again. If this stays, restart that Mac. | Try again | `macBroken` |
| The computer in an app without Roundhouse does | Your computer is there, but something went wrong on it. Try again. If this stays, restart that computer. | Try again | `macBroken` |
| Roundhouse on another Mac is too old, or too new | Your Mac is there, but this app does not understand its answer: one of the two is too old. Update this app, and ask Claude Code on that Mac: “Please update Roundhouse.” Then try again. | Try again | `macUnknown` |
| The program on the computer is | Your computer is there, but this app does not understand its answer. Update this app and the program on that computer, then try again. | Try again | `macUnknown` |
| LM Studio or Ollama was closed | Nothing is lost: it is still set up. Is it open on your computer, with its server switched on? Then try again. | Try again | `serverAway` |
| It has a password now | LM Studio wants a password now. Type it, then connect again. | Type its password | `serverLocked` |
| It answers with an error | LM Studio is there, but it could not answer (error 500). Try again. If this stays, switch its server off and on. | Try again | `serverSays` |
| It answers with something else | LM Studio sent an answer this app does not understand. Try again. If this stays, update this app. | Try again | `serverSays` |

## The way to the Mac away from home (iPad and iPhone only)

| When | What it says | Next | In the code |
|---|---|---|---|
| The device was locked when the app started, so its pairing could not be read | This iPhone could not open its saved connection to your Mac, which it needs away from home. That can happen when the app starts while the iPhone is locked. Try again. If this stays, restart this iPhone. Your settings are not changed. | Try again | `codeUnread` |
| The pairing was lost, or taken out here or in another app | Away from home the app can't reach your Mac until you pair this iPhone with it again. When you are at your Mac: open the page of Roundhouse there (Claude Code can open it for you) and press “Pair a device” in its Settings, under Connection. Then scan the code it shows. | Scan the code | `codeGone` |
| The person chose Address only, and the Mac does not answer | “Address only” is chosen here, so away from home the app can't reach your Mac. Press “Use Automatic”: it then works at home and away. | Use Automatic | `addressOnly` |

## A company's key

| When | What it says | Next | In the code |
|---|---|---|---|
| No company is picked | Pick the company first. | Test and save | `noCompany` |
| No key is pasted | Paste the key first. | Test and save | `noKey` |
| The key opens no AI | OpenAI took the key, but offers no AI for it. Make a new key on their site, or pick another company. | Test and save | `noModels` |
| The key is wrong | OpenAI refused that key. Check it was pasted whole, or make a new one. | Test and save | `companySays` |
| The account is empty | OpenAI says the account has no credit left. Add some on their site, then tap Test and save again. | Test and save | `companySays` |
| Too many questions | OpenAI says too many requests right now. Wait a minute and try again. | Test and save | `companySays` |
| The company does not take the question | OpenAI did not accept the question. Try again. If this stays, pick another company or make a new key. | Test and save | `companySays` |
| The company has trouble | OpenAI is having trouble right now (500). Try again in a minute. | Test and save | `companySays` |
| Any other answer | OpenAI could not answer (error 418). Try again. If this stays, pick another company. | Test and save | `companySays` |
| No internet | OpenAI could not be reached. Check that this device is online, then try again. | Test and save | `companySays` |
| It takes too long | OpenAI did not answer in time. Try again. | Test and save | `companySays` |
| The connection broke | The connection to OpenAI broke before the reply was complete. Press “Test and save” again. | Test and save | `companySays` |
| It answers with something else | OpenAI sent an answer this app does not understand. Try again. If this stays, update this app. | Test and save | `companySays` |

## Keeping it on this device

| When | What it says | Next | In the code |
|---|---|---|---|
| The device is locked | This device was locked just now. Try again. | Try again | `notSaved` |
| Two apps save at the same moment | Another app is changing this. Try again. | Try again | `notSaved` |
| A newer app saved it | Another of your apps is newer, and it already chose who answers on this device. Update this app in the App Store, then open this page again. |  | `notSaved` |
| The device refuses | This device did not let the app keep it. Close the app, open it again and try once more. |  | `notSaved` |
| Anything else | It could not be saved. Try again. If this stays, restart this device. | Try again | `notSaved` |
| The device refuses to take it out | This device did not let the app remove it. Close the app, open it again and remove it once more. |  | `notRemoved` |
| It could not be taken out, anything else | It could not be removed. Try again. If this stays, restart this device. | Try again | `notRemoved` |

## The code a Mac shows (iPad and iPhone only)

| When | What it says | Next | In the code |
|---|---|---|---|
| The camera was refused | This app may not use the camera. Allow it in the iPad’s Settings, or go back and type the Mac’s address instead. | Open Settings | `noCamera` |
| Another code was scanned | That is not a code from Roundhouse, or it was not read well. On your Mac, press “Pair a device” again and scan the new code. | Scan the code | `notACode` |
| No internet | This iPad is not online. Connect it to the internet, then scan the code again. | Scan the code | `codeOffline` |
| The code did not get through | The code could not be sent to your Mac. Check that this iPad is online. On your Mac, press “Pair a device” again and scan the new code. | Scan the code | `codeNotSent` |
| The Mac's side did not take it | That code did not work. It may be too old. On your Mac, press “Pair a device” again and scan the new code. | Scan the code | `codeTooOld` |
| The connection is lost while the Mac waits for the code | No connection to your Mac right now. Is this iPad online? This page tries again by itself. |  | `macAwayWhilePairing` |
| Nobody typed the code at the Mac for 5 minutes, or it was refused there | Your Mac did not say yes in time. A code works for 5 minutes. On your Mac, press “Pair a device” again and scan the new code. | Scan the code | `codeRanOut` |
| A device that cannot keep the keys for it | This iPad can't be connected with a code. Go back and type your Mac's address instead: Roundhouse shows it when it is set up. |  | `noCodes` |
