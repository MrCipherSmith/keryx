# Use Keryx Desktop from Telegram

Connect a bot once on your Mac, then share individual Desktop sessions with their own Telegram topics. A message from your phone and a message from Desktop use the same session, model and conversation. The Mac, the local `keryx serve` process and the Desktop session need to remain available while you work from Telegram.

You need Keryx Desktop and a local `keryx` of the same release or newer. Nothing has to be enabled first: once a bot is connected, any local session can be shared. Desktop and the service must use the same local Keryx configuration profile. The screenshots show the Desktop UI in a browser with simulated native responses. The QR code and account and forum details are examples.

In earlier releases this was a preview that needed the variable `KERYX_DESKTOP_TELEGRAM_PREVIEW=1`. The variable no longer does anything. You can leave it set or remove it.

This bot is not the operator assistant's bot, and each side refuses the other's. Both bots may join the same group. The assistant has a bot and topic of its own, set up in Settings → Assistant; see [Use the assistant chat in Desktop](assistant-chat.md). Settings → Integrations shows that bot's state in a card above Telegram.

## 1. Start the local service

1. Open **Settings → Integrations → Telegram**.
2. Select **Set up and start** on a fresh setup, or **Start** if it is already configured. **Complete setup and start** adds the missing local API credential when the listener is configured but setup is incomplete.
3. Wait for **Running · Desktop managed**. If **Running · external** appears, Keryx has found a compatible listener started outside Desktop. Manage that listener from the process that started it.

![Telegram in Settings with the local service unconfigured and the Set up and start button](assets/desktop-telegram/start-service.png)

The service is shared across projects in the same Keryx configuration profile. Closing Settings or changing projects keeps it running. **Stop** and **Restart** act on the Desktop-managed listener and preserve its configuration and bot pairing. They can interrupt attached sessions. Quitting Desktop closes its sessions and stops its managed listener. An external listener keeps running for other clients.

## 2. Pair your account and forum

1. Create a dedicated bot with [@BotFather](https://t.me/BotFather) and prepare a Telegram group with **Topics** enabled. Keryx creates session topics inside this forum group.
2. With the local service running, paste the token into the **Bot token** password field and select **Connect bot**. Use that field for the token. The QR code and manual pairing code identify the pairing attempt.
3. Scan the QR code with your phone or choose **Open in Telegram**. Tap **Start** in the private bot chat if Telegram prompts you. For the manual path, select **Copy code** and send the code to the bot in that private chat. The initial code is single-use and expires after ten minutes.
4. Back in Desktop, verify the displayed Telegram account ID and select **This is my account**.
5. Add the bot as an administrator in the forum with **Manage Topics** permission. Use the same Telegram account that claimed the code. If the bot is already an administrator and Keryx is still waiting for the group, send the one-time `/keryx_pair_forum` command displayed in Desktop in that forum from the confirmed account.
6. Verify the displayed forum and select **Confirm connection**. Once connected, select **Test connection**. The result appears beside the button and names the group; the test message is in **General**.

![Telegram pairing showing the demonstration QR code, Open in Telegram, and Copy code](assets/desktop-telegram/pair-bot.png)

![Telegram pairing showing the verified forum and the Confirm connection button](assets/desktop-telegram/confirm-forum.png)

![Connected bot card with the bot name, the group, Open group, Test connection, Change bot token, and Disconnect](assets/desktop-telegram/connected-bot.png)

The card at the top of **Bot connection** shows which bot is connected and to which group, how many Telegram accounts may write to it, and the permission mode. **Open group** opens the group in Telegram. The mode is the default for Telegram messages to a session shared from a terminal, until `/mode` changes it in that session: in **Trust mode** ordinary commands in the project run without a question and dangerous ones still ask, see [Permissions in a topic](drive-keryx-remotely.md#permissions-in-a-topic). A Telegram message to a Desktop session always asks, also when that session is in Trust or Auto, and so does everything that message leads to: see [What a Telegram message leads to](#what-a-telegram-message-leads-to). What you type in Desktop follows the mode of the session.

The local service checks the bot in the background, about once a minute while Settings is open. **Connected** means that Telegram answered, the bot is an administrator with **Manage Topics**, and Topics are on. While the service starts, or before Telegram has answered, the card says **Checking…**. Otherwise it says **Not working** and why. A bot you paired earlier shows its group too; you do not need to pair it again.

You can reopen Integrations to resume a pending pairing. **Check pairing** reloads its status. If the code expired or the account is wrong, select **Cancel pairing** and start again. When changing or storing a token, use the masked field and keep both the token and live pairing code out of screenshots and support messages. [Telegram bot creation and deep links](https://core.telegram.org/bots/features#botfather)

## 3. Share one Desktop session

1. Open the project in Keryx Desktop and go to **Sessions**. Open or create the session you want to share.
2. Click the paper-plane **Telegram session** icon in the session header. Give the topic a name or use the default, then select **Share in Telegram**.
3. Once the dialog says the session is shared, use **Open topic** or open the topic in the paired forum on your phone.
4. Send a short prompt such as `Reply with “Keryx is connected.”`. The Desktop transcript shows the message with **Via Telegram**. For a two-way check, send another prompt from Desktop and look for its final reply in the same topic.

![Telegram session dialog with an optional topic name and Share in Telegram](assets/desktop-telegram/share-session.png)

![Active Telegram session dialog with Open topic and Detach](assets/desktop-telegram/attached-session.png)

You can attach several sessions in the same project. Each session gets a separate topic. Switching to another session or project keeps each attachment with its original session. Keryx does not copy previous turns into a new topic.

## 4. Work from either interface

| Action | Behavior |
| --- | --- |
| Send a text message in the topic | The paired account starts a turn in that session. Desktop shows its busy state and transcript. |
| Send another message while the session is busy | Telegram gets a busy reply. Wait for the current turn, then resend the message. |
| Forward somebody else's message to the topic | The session reads it as outside text, not as your words. It is never a command such as `/stop`, and what it leads to needs your approval. Desktop shows **Forwarded** on it. |
| Send `/status` in the topic | Check whether the attached session is idle or working. |
| Send `/stop` in the topic | Request cancellation of that topic's current Telegram-origin turn. A turn started in Desktop stays under Desktop control, and so do a child agent and the turn that reads its answer: stop those in Desktop. |
| Answer an approval request | Choose **Allow** or **Deny** under the request in the topic, or answer it in Desktop. See [Approve from the topic](#approve-from-the-topic). |
| Send another command, such as `/history` | The topic refuses it and says why. The bot has one command menu for all its topics, and `/history` works only in the topic of a `keryx shell` session. |
| Answer a question | Press an option under the question in the topic, or answer it in Desktop. For your own words, press **✍ Other answer** where the question offers it, and reply to the message that follows. See [Answer questions from the topic](#answer-questions-from-the-topic). |
| Choose **Detach**, archive the session or move it to the trash in Desktop | Detach this session and close its topic for new work. Existing Telegram messages remain readable. To resume from Telegram, attach the session again. |

The integration sends final answers and limited progress messages. When a model call fails, for example because the provider account has no credit, the topic gets one short line with the reason. Tool results, internal reasoning and earlier history stay out of the topic. **The text of a command or a change does reach Telegram when it needs your approval,** and everyone in the forum can read it. Keep the forum private and grant access to people who can read the session's replies. Telegram turns use Ask mode and remain subject to project policies and Desktop confirmations.

### Approve from the topic

When the session, a subagent or a child agent asks for approval, the topic gets the request with **Allow** and **Deny**. This holds for work you started in Desktop too.

- **You see all of it, or you cannot allow it.** The request shows the whole command, change or arguments, and for a child agent's command the folder it runs in. When it is longer than about 1,500 characters or holds characters you cannot see (such as zero-width or blank-looking ones), only **Deny** is there; allow it in Desktop.
- **Only the paired account can answer,** once per request. There is no "Always" button.
- **The first answer counts,** from the topic, Desktop, Team Hub or the assistant's bot. The other copies close, and the topic says where it was answered.
- **Some requests stay in Desktop.** The topic then says that a request waits and why, without its text:
  - a command Keryx marks as destructive, such as one with `sudo`, `git push --force`, or `rm -rf` on a home folder;
  - one that publishes, or sends a file with a web request, by mail or to cloud storage, such as `git push`, `curl -F file=@…` or `aws s3 cp … s3://…`;
  - a start of another agent: an external child agent, or a known agent program in a command, such as `claude -p` or `codex exec`;
  - one that reads or passes on credentials: known files such as `.env`, `~/.aws/credentials` or an SSH key, known commands such as `gh auth token`, or a password on the command line (also `mongosh -p`, `htpasswd -b`, `ldapsearch -w`, `zip -P`, `openssl enc -k` and `curl -d password=…`; `mongo` and `zip` are read where they start a command, are written as a path or follow `docker … exec <name>`);
  - one that holds a secret or personal data Keryx recognizes, such as a value under `password:` or `API key:`, or a phone number;
  - one whose program Keryx cannot read, such as downloaded or decoded text sent to a shell;
  - what needs a confirmation of its own.
- **This recognizes known forms; it is not a guarantee.** A command can do the same in a form Keryx does not know, for example through a script in the project, and then it gets buttons. **Ordinary deletions and work on another machine get buttons too:** `rm -rf build`, `git reset --hard`, `git clean -fdx`, `git branch -D`, `docker rm -f`, a `DROP TABLE`, `ssh`, `scp` and `rsync`. Read the command before you allow it.
- **The buttons expire** after an hour, or with the request when it has a shorter limit. An expired button approves nothing, and a request with no limit of its own stays open in Desktop. After **Detach** or a lost connection the buttons go away and approve nothing, and an open request waits in Desktop.
- **A request that follows outside text,** such as a web page or a child agent's own request, says so. Check it with care.

The background service must be at least as new as Desktop. With an older one, the topic says that a request waits in Desktop.

### Answer questions from the topic

When the session asks you a question, the topic gets it with one button per option. The rules are those of an approval: only the paired account answers, the first answer counts, and the other copies close and say where it was given.

- **Your own words.** A question that takes them has the button **✍ Other answer**. Press it, then reply to the message that follows within five minutes. An ordinary message in the topic does not answer the question.
- **Some questions stay in Desktop.** The topic then says that a question waits and why, without its text: a question that the session itself marks as an action or as one that cannot be undone, clearly asks for a credential (a password, a token, a key, a code received by SMS, mail or an authenticator, the contents of a file such as `.env` or `id_rsa`), may hold a secret, holds hidden characters, or is too long (about 3,000 characters).
- **No typed answer for some questions.** When a question asks you to hand something over (paste, enter, send, give, share, and the like, whatever the thing is), or only may ask for a secret, the topic shows its option buttons without **✍ Other answer**. A question that has no options and may not have a typed answer waits in Desktop. Never send a password or a key to the topic.
- **The buttons expire** as approval buttons do, and a question with no limit of its own stays open in Desktop.

### What a Telegram message leads to

Work that began with a Telegram message asks to its end, whatever the mode of the session:

- **A child agent it starts.** You approve the start in Desktop, and then each command and file change of the child, in all of its later turns, also when you write to that child from Desktop. In a session in Ask mode a managed child cannot be started at all, from Telegram or from Desktop.
- **A message it sends to a child you started in Desktop.** The child asks for that turn, and for what goes on with it until the child reports it done. Your own messages to the child follow the mode of the session again after that.
- **The turn that reads the child's answer,** and whatever that turn starts.
- **A `keryx shell` it opens** in the Desktop terminal: it opens in Ask mode.

A message to the assistant's own bot follows another rule: routine work follows the session's mode, and only what can do harm asks. See [Work that starts from Telegram](assistant-chat.md#work-that-starts-from-telegram).

The questions are cards in Desktop and in the [topic](#approve-from-the-topic). They wait as long as the questions of the Telegram message itself, five minutes by default, and are then denied. If you allowed the assistant to relay Desktop requests, its Telegram card has the same question, and the first answer counts. A request the card cannot show whole has only **Reject** or **Deny** there, so you approve it in Desktop: that is any request over about 1,500 characters. With **Show what an edit changes in Telegram** on in the assistant's settings, a longer edit keeps its yes button when the card lists every file it touches. The time a child waits for your answer does not count against the time limit of its turn, up to an hour for one turn.

Some external agents cannot ask: Antigravity, Grok Build, and a one-shot external run. A Telegram message cannot start or address them, and the reply says why. Claude and Codex run a few commands they know to be read-only, such as `git status`, without asking Keryx; nothing in Keryx can turn that into a question.

Work you start in Desktop is not affected, also while a Telegram message is worked on in the same session. When Keryx cannot tell where a child's work began, as for a child started before this version, it asks.

## 5. Change the bot or disconnect

| Action | What to expect |
| --- | --- |
| **Change bot token** for the same bot | The token field opens; **Cancel** closes it. After **Check new token**, Keryx checks the new token and the bot's forum rights. Confirm the replacement. A successful same-bot switch keeps the forum and existing session bindings. |
| **Change bot token** for a different bot | Pair the account and forum for the candidate bot. Confirm the switch. Old topics are retired. Reattach the sessions you want to share to create fresh topics. |
| **Disconnect → Disconnect bot** | Remove the machine-wide bot connection, erase the bot token from this machine (also the files of an older Keryx), and attempt to delete its managed topics. Check the result for topics Telegram did not delete. |
| **Stop** or **Restart** under **Local service** | Change the service state while preserving the bot pairing. |

Keryx checks that Telegram accepts the new token's polling connection before activating it. After a failed change, refresh the status before retrying. If Keryx can recover the previous bot after revoking old bindings, the bot can become available again with fresh attachments.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| **Telegram pairing is unavailable** | Start the local service, and check that Desktop and the service use the same profile. A service started from an older Keryx cannot do this: update Keryx and restart it. |
| **No Telegram bot is connected** in the **Telegram session** dialog | Connect a bot in **Settings → Integrations → Telegram**, then open the dialog again. |
| **The Telegram bot is not running** in the **Telegram session** dialog | A bot is connected, but the service does not reach Telegram through it. The bot card in **Settings → Integrations** names the cause. If Telegram did not answer when the service started, the service tries again by itself, at most a minute apart. |
| **Unavailable** or an occupied port | Read the message under **Local service**. If the process is external, stop or restart it from its owning terminal. A second service using the same bot token can conflict with Telegram polling. |
| The pairing is waiting for the forum | Use the confirmed Telegram account, enable Topics in the group, and give the bot **Manage Topics**. If the bot is already an administrator, send the displayed command, including the bot username when shown, then choose **Check pairing**. |
| **Not working** on the bot card | Read the line in the card. It names the cause: Telegram does not answer, the token is no longer accepted, the bot is not in the group, **Manage Topics** or Topics are off, another program uses the same bot token, or the assistant on this machine uses the same bot. After you fix the group, the card changes within a minute. After a token conflict, stop the other program and restart the local service. If the assistant uses the bot, create a second bot and use **Change bot token**. |
| **Bot name unknown** on the bot card | The local service is older than Desktop and does not report the bot. Update Keryx and restart the service. |
| **Last connection attempt failed** | Read the reason under **Bot connection**. The local service keeps the latest activation failure after closing the pairing. The message clears after a successful activation or a service restart. |
| A revision conflict or uncertain outcome | Refresh the status first. Another Settings window or `/channels` may have changed the connection while you were looking at it. |
| **Test connection** works, but the bot ignores a session prompt | **General** is used for the connection test. Send the prompt to the session's own topic from the paired account. Check the session is still attached and Desktop is running. |
| **Telegram reply delivery could not be confirmed** | The turn has finished and its reply is available in Desktop. Check the topic before resending. An unconfirmed request may still have reached the service. |
| The bot is set up in another local profile | Open Desktop and start the listener with that profile. Settings and credentials are profile-wide, so opening a different project alone does not switch profiles. |

For the existing terminal workflow, use `/channels` to manage the connection and `/remote-control` inside a shell session to attach it. `/remote-policy` and `/rendering` manage terminal Telegram defaults. For terminal setup and the local HTTP API, see [Drive Keryx remotely](drive-keryx-remotely.md). For component ownership and verification, see the [Desktop Telegram module](../desktop-telegram-module.md).
