# Assistant and Telegram

Two features help you when you are not inside one session: the **assistant**, one chat above all your projects, and **Telegram**, for answering from a phone. This page helps you choose and start; each has a detailed guide.

| I want to | Use | Guide |
|---|---|---|
| Ask what runs in my projects, and send work to them from one chat | The assistant chat. No Telegram needed | [Use the assistant chat](../guides/assistant-chat.md) |
| Get requests of all my sessions on a phone, and give the assistant work from there | The assistant with its own bot | [The assistant's own bot](../guides/assistant-chat.md#telegram-the-assistants-own-bot) |
| Go on with one particular session from a phone | A second bot, and **Telegram session** in the title bar | [Use Keryx Desktop from Telegram](../guides/desktop-telegram.md) |

The two bots are separate, and each side refuses the other's. Both may be in the same Telegram group.

## Use the assistant chat

Choose **Assistant** at the bottom of the rail and ask something, such as "Which sessions are open in my projects?". Type `@` to name a project or a session, then say what to do there. Before the assistant opens a new session in a project, it shows you the project and the exact text:

![Assistant chat: an answer about open sessions, then a card "Open a new session in orchard and send this?" with No and Yes, and the Status panel on the right](../images/desktop/assistant-request.png)

- The answer of the project's session comes back into this chat.
- Requests and questions from those sessions come here too. The assistant answers the routine ones it is allowed to, and you get a card for the rest.
- **Status** on the right lists the sessions the assistant started, the background process, other live sessions, pending requests and their history.
- The chat has its own model and starts in **Trust** mode. After it read text from outside, such as session names, it asks again before it acts.

## Set up the background assistant

The chat works without it. The background process is what relays requests to Telegram and answers there while the app is closed. Set it up in **Settings → Assistant**:

![Settings, Assistant tab: the background process with Start, and the fields for the assistant's own Telegram bot](../images/desktop/settings-assistant.png)

1. Create a bot with [@BotFather](https://t.me/BotFather) for the assistant only, and add it to a Telegram group with topics.
2. Fill in **Bot token**, **Chat id** and **Allowed user ids**, and choose **Save Telegram**.
3. Choose **Start** under **Process**.

Opening the app starts the assistant again, unless you turn that off under **Launch**. **Start the assistant when you log in** keeps it running without the app; it still needs the app open to work in projects.

Once the bot is set up, the text of requests from your sessions is sent to Telegram, and to the model that writes a suggestion. To stop that, clear **Send requests from app sessions to Telegram**. [Configure the assistant](../guides/assistant-chat.md#configure-the-assistant-in-settings) explains every option, the limits on spending, and what the assistant may answer.

## Share one session in Telegram

1. In **Settings → Integrations**, choose **Set up and start** under **Telegram** and connect a bot. The [illustrated guide](../guides/desktop-telegram.md) walks through it.
2. In a session, choose the paper-plane button **Telegram session** and then **Share in Telegram**.

The session gets a topic of its own, where you write to it, answer its questions and allow or deny requests. A message from Telegram always asks for approvals, whatever mode the session is in. Requests that could do harm have no **Allow** button there and wait in the app.

The Mac, the app and its local service have to be running while you work from Telegram. How the parts fit together is in the [Desktop Telegram module](../desktop-telegram-module.md).
