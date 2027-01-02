# Make and share a page with folios

A **folio** is one self-contained HTML page the agent makes for you: a report, a plan, a diagram, a small interactive tool. Keryx Desktop shows it next to the chat, and you can save it as an HTML file or a PDF.

## Make a folio

Ask in a session, in your own words: "make a folio with the plan for the quarter", "show the module dependencies as a folio". The agent writes the page to `.keryx/folios/` in the project and opens it in the **Folios** group of the side panel.

![A chat where the agent made a page, and the page open in the Folios group with Share, Save HTML and Save PDF above it](../images/desktop/folios-panel.png)

To change it, say what to change. The page on screen reloads when the file changes.

The **Folios** button in the strip at the window's right edge lists every folio of the project, newest first. A link to a folio in a session's messages opens it there too. **Fill the window** gives the page the whole window; Esc or the same button goes back.

## Save it

- **Save HTML** writes the page as one file. It opens in any browser, without Keryx.
- **Save PDF** prints the page with the Google Chrome installed on your Mac. The page can set its own paper size; without one it is A4. Without Chrome, save the HTML file and print it from any browser.

A folio is an ordinary file, so you can also commit it or copy it. Whether `.keryx/folios/` is committed is up to your project's `.gitignore`.

## Share it through the Team Hub

**Share** puts the page on the [Team Hub](../team-hub.md) of the project. Nothing leaves your computer before you press **Publish to the Hub**. You choose who can open it:

| Level | Who can open the page |
|---|---|
| **Only me** (the default) | you, signed in to the Hub |
| **People on the Hub** | everyone signed in who can open this project, from the list or through the link |
| **Anyone with the link** | whoever has the link, without signing in |

The dialog then shows the link to copy. **Update the page** sends the current file and keeps the link and the level. After any other level, a link given to anyone stops working for good; choosing that level again makes a new link. **Remove from the Hub** deletes the copy there, and the file in the project stays.

The project has to be connected to a Hub (`keryx hub connect`), with your token in the environment variable that connection names. It is the same setup as for [session sync](team-hub-session-sync.md). "Only me" needs a personal token: on a Hub where everyone uses one shared token, everyone who holds it can open and change the page, and the dialog says so.

The same from a terminal: [`keryx folio`](../cli-reference.md#folio). On the Hub, the **Folios** page of the project lists what you may open, and there you can change the level or delete a page too. An agent cannot publish with an agent key, and Keryx asks you before an agent runs `keryx folio publish` or `keryx folio access`.

Before you share a page more widely, read it: it can hold names, numbers or code from your project.

## What a folio can and cannot do

A model writes the page, so Desktop and the Team Hub run it isolated:

- Its scripts run, but it cannot reach Keryx, your project's files, or the sites you are signed in to.
- It loads nothing from the network and sends no requests. Styles, scripts, pictures and fonts have to be inside the file.
- It keeps nothing between visits: storage and cookies are off, and so are dialogs, popups, downloads and links to other pages.

Keryx Desktop enforces the second point in the browser engine as well, for a folio on screen and for one it prints to PDF. On the Team Hub the page is shown by the visitor's own browser, which applies the page's rules but leaves two ways out: WebRTC, and in Safari also `preconnect` links. Do not open a page on the Hub if you suspect that it was written to send its content away.

These limits belong to the viewer. A saved HTML file opened in a browser is an ordinary web page, so open one from someone else with the same care as any other file.

## Limits

- One `.html` file directly in `.keryx/folios/`, at most 8 MiB. Its `<title>` is the name in the list.
- In a project over SSH you can list, open and save folios, but the agent cannot open one for you. The list shows file names, and leaves out files that Git ignores.
- In a project over SSH, **Share** works through the keryx on that server, so the Hub connection and the token have to be there.
- On the Hub, one person can keep 200 folios, 512 MiB together.
