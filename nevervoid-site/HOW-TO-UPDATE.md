# Updating nevervoid.com yourself

Use the website editor, **Pages CMS**, in your browser or on your phone.
Every **Save** goes live on www.nevervoid.com in 3–5 minutes.

## First time (about 5 minutes)

1. Go to **https://app.pagescms.org** and click **Sign in with GitHub**.
2. Allow the Pages CMS GitHub app on the `antonypratap` repository when asked.
3. Open the repository. At the top, choose the branch
   **claude/hopeful-allen-89xrx3**: that's the one the live site is built from.
4. Bookmark the page. Next time, open the bookmark and you're in.

## What you can edit (left-hand menu)

| Menu | What it changes |
|---|---|
| **Gallery photos** | Add a photo: **Add item** → choose the page → upload the photo → write a short description → **Save**. The newest photo shows first in that gallery. |
| **Page headlines** | The big title and intro text at the top of the homepage and the main service pages. |
| **FAQs (main pages)** | Questions and answers on the homepage, headshot, corporate, branding, fitness, female fitness and Christmas pages. |
| **Gallery page text** | Intros, sections and questions on the smaller gallery pages (studio headshots, LinkedIn, events, dance, food…). |
| **Prices & packages** | Prices and what each package includes. Every page, FAQ and Google listing that shows a price updates together. Change **Prices last checked** when you change a price. |
| **Business details** | Phone/WhatsApp, email, address, booking links, social links and Instagram accounts. |
| **Journal posts** | Write or edit articles. Tick **Draft** to save without publishing. |

## Good to know

- **Prices in text:** type `{{headshot.priceText}}`, `{{fitness.priceText}}` or
  `{{christmas.priceText}}` in any text and the current price appears there.
  Then you never have to hunt down old prices.
- **Christmas season:** in the editor, open Packages → Christmas photoshoot and
  tick **Show Christmas on the website** in November. That brings back the
  homepage block, the menu links and booking on the Christmas page. Untick it
  after Christmas; the page stays at its address with the photos only.
- **Photo descriptions** are what Google reads. Describe the photo in a few
  words (who, what, where), and skip client names unless they agreed.
- **Headlines:** keep the service and "Bangalore" in them.
- **If something looks wrong** after saving, the editor's history lets you
  undo it, or ask Claude. If a save ever breaks the build, the current site
  simply stays up (Cloudflare → Workers & Pages → nevervoid → Deployments
  shows why).
- **Still for Claude:** new pages, layout and design changes.

## Without the editor (on github.com)

You can also drop photos into `nevervoid-site/new-photos/<service>/` on
github.com (see [`new-photos/README.md`](new-photos/README.md)), or edit the
files in `nevervoid-site/content/` directly.
