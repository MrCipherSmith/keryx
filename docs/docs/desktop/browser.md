# Test in the built-in browser

The **Browser** group of the side panel (⌘⇧B) is a browser that you and the agent share. The agent can start your web app, click through it like a user, check the result, and record a video. You watch, stop it, repeat a run, or keep it as a test.

![The browser panel during a run: the strip shows Step 6 of 6 and Stop, and the page shows the order form being filled](../images/desktop/browser-running.png){ width="480" }

For everything on this page, have Google Chrome installed. The panel then runs on Chromium, with a profile of its own and not your Chrome profile. Without Chrome it falls back to WebKit: pages open, but whole test runs and video are not available.

## Ask the agent to test a page

Say what a user does and what should happen:

> Test the order page: order three Gala apples and check that the total is €102. Record a video.

1. If the app is not running, the agent asks to start its dev server.

    ![Dialog "Start the project's dev server?" with the command npm run dev and the buttons Don't start and Start](../images/desktop/browser-dev-server.png){ width="440" }

    The command is the `dev`, `start` or `serve` script of a `package.json` in the project. The server runs in a terminal tab. Your answer is remembered for the project, and asked again only if the script changes.

2. In **Ask** mode the agent asks before the run itself, and the card lists the steps.
3. While the test runs, the strip over the page shows the step. **Stop** ends the run at that step.
4. The chat gets a card with the result.

    ![Card "Browser test passed, 7 steps, 879 ms" with Watch video, Show in Finder, Repeat and Save as test](../images/desktop/browser-passed.png){ width="560" }

In one run the agent can open pages, fill forms, choose options, press buttons and keys, scroll, drag, upload a project file, answer dialogs, change the page size, and check what the page and its console then show. It reads the page as text, so a passing run is fast and takes no screenshots.

### When a test fails

The run stops at the first step that fails. The card names the step and the reason, such as what covers a button, and **Show screenshot** opens the page as it was at that moment.

![Card "Browser test failed at step 6 of 6" with the reason, Show screenshot and Repeat](../images/desktop/browser-failed.png){ width="560" }

### Repeat a run or keep it as a test

- **Repeat** does the same steps again without the agent and without spending tokens.
- **Save as test** writes a passed run as a [Playwright](https://playwright.dev/) test, into the `testDir` of your Playwright config or into `e2e/`. The file is yours: it runs without Keryx, in CI too. If the project has no Playwright yet, the card tells you to run `npm init playwright`.

![The card after Save as test: Saved as e2e/order-your-total-is-102.spec.ts, with the command that adds Playwright](../images/desktop/browser-save-test.png){ width="560" }

A run that named elements by the agent's own references instead of by label or text offers neither button.

### Video and screenshots

Ask for a video to get the run as an MP4 with the agent's pointer and the name of each step. **Watch video** plays it in the chat, and **Show in Finder** shows the file. Videos are in `.keryx/browser/recordings/` (the newest 30 are kept), and screenshots of failures in `.keryx/browser/screenshots/`.

## Check the interface after every change

Turn on **Check UI changes** in the panel's tab row. After each turn that changed an interface file (such as `.tsx`, `.vue`, `.css` or `.html`) without looking at a page, the agent is asked to test the change in the panel. It is off until you turn it on for the project, and it does not notice files changed by a shell command. It is not available in projects over SSH.

## See the page in another size

![Page size menu with Fit the panel, Phone 390 × 844, Tablet 820 × 1180 and Desktop 1440 × 900](../images/desktop/browser-page-size.png){ width="480" }

**Page size** shows the page as on a phone, a tablet or a desktop, scaled to fit the panel. The size stays with the tab. **Fit the panel** goes back.

## Show the agent an element

Choose **Pick an element** (⌘⇧C) and click something on the page. It is added to your message, so you can write "make this button larger" and the agent knows which one.

## Sign in

| Where | How |
|---|---|
| Your own app on this Mac | Export a test password in your shell profile under a name that begins with `KERYX_TEST_`, such as `KERYX_TEST_PASSWORD`. Start Keryx again and tell the agent the name |
| A site you use in Chrome | Accept the offer to use Chrome's sign-in for the open site, or choose **Import cookies from Chrome** |
| A site that must stay in your Chrome | **Let the agent use your Chrome** connects to your own Chrome. In Chrome 144 or newer, first turn on remote debugging at `chrome://inspect/#remote-debugging`. The agent works there on tabs it opens, and asks before each site |

The value of a test password goes only into a password field of a page on your own machine. The browser and terminal tools do not tell it to the agent, but a screenshot or video of a page that prints it does show it, and a shell command the agent runs can read the variable. Use a password made for tests.

By default all local projects share one browser storage, so you sign in once. **Settings → Desktop → Sign-ins → Per project** separates them. A project over SSH always has its own.

## What is protected

- The agent asks before it works on an outside site. **Allow once** lasts until the tab opens another page. A site you did not allow is left out of what the agent reads and of videos.
- Files are uploaded only to pages on your own machine.
- Pages and picked elements stay with the session that opened them.
- **Open in Chrome** opens the current page in your own browser, with your sign-ins and without the agent.
