# Make and share a page with folios

A **folio** is one self-contained HTML page the agent makes for you: a report, a plan, a diagram, a small interactive tool. Keryx Desktop shows it next to the chat, and you can save it as an HTML file or a PDF.

## Make a folio

Ask in a session, in your own words: "make a folio with the plan for the quarter", "show the module dependencies as a folio". The agent writes the page to `.keryx/folios/` in the project and opens it in the **Folios** group of the side panel.

To change it, say what to change. The page on screen reloads when the file changes.

The **Folios** button in the strip at the window's right edge lists every folio of the project, newest first. A link to a folio in a session's messages opens it there too. **Fill the window** gives the page the whole window; Esc or the same button goes back.

## Save it

- **Save HTML** writes the page as one file. It opens in any browser, without Keryx.
- **Save PDF** prints the page with the Google Chrome installed on your Mac. The page can set its own paper size; without one it is A4. Without Chrome, save the HTML file and print it from any browser.

A folio is an ordinary file, so you can also commit it or copy it. Whether `.keryx/folios/` is committed is up to your project's `.gitignore`.

## What a folio can and cannot do

A model writes the page, so Desktop runs it isolated:

- Its scripts run, but it cannot reach Keryx, your project's files, or the sites you are signed in to.
- It loads nothing from the network and sends no requests. Styles, scripts, pictures and fonts have to be inside the file.
- It keeps nothing between visits: storage and cookies are off, and so are dialogs, popups, downloads and links to other pages.

These limits belong to the viewer. A saved HTML file opened in a browser is an ordinary web page, so open one from someone else with the same care as any other file.

## Limits

- One `.html` file directly in `.keryx/folios/`, at most 8 MiB. Its `<title>` is the name in the list.
- In a project over SSH you can list, open and save folios, but the agent cannot open one for you. The list shows file names, and leaves out files that Git ignores.
- Publishing a folio to the Team Hub is not available yet.
