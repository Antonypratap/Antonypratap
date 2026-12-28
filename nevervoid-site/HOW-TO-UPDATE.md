# Updating nevervoid.com yourself

Everything is done on **github.com** in your browser. Each time you click
**Commit changes**, Cloudflare rebuilds the site and it is live in 3–5 minutes.
If a change breaks the build, the old site simply stays up: check
Cloudflare → Workers & Pages → nevervoid → Deployments for the error.

Always commit to the branch the site is published from
(`claude/hopeful-allen-89xrx3`), shown at the top left of the file list.

## 1. Add new photos

See [`new-photos/README.md`](new-photos/README.md). In short: open
`nevervoid-site/new-photos/<service>/`, click **Add file → Upload files**,
drop in your photos, commit. Name files with a few words about the photo
(`linkedin-headshot-startup-founder.jpg`), or describe them in a
`captions.txt` in that folder. They appear first in that service's gallery.

## 2. Change prices or what a package includes

Open `nevervoid-site/src/packages.js`, click the pencil (Edit), change the
numbers or text between the quotes, and commit. Change both `price` (digits
only) and `priceText` (as shown, e.g. `'₹6,499'`), and update
`PRICES_UPDATED` at the top to the current month. Every page, FAQ and
Google listing that shows the price updates together.

## 3. Write a Journal post

In `nevervoid-site/src/content/blog/`, click **Add file → Create new file**,
name it like `what-to-wear-for-a-family-photoshoot.md`, and start with:

```
---
title: What to Wear for a Family Photoshoot in Bangalore
description: One or two sentences for Google (about 150 characters).
date: 2027-01-15
author: Antony Pratap
category: Headshots
image: Family-photography-studio-bangalore
related: /Family-photography-studio-bangalore, /contact
---

Your article text here. Leave a blank line between paragraphs.

## A heading

More text. **Bold**, *italic* and [links](/Maternity-Photography) work.
```

`category` is `Headshots` or `Fitness` (or another word for a new topic);
`image` is the gallery whose first photo is used as the post's picture.

## Tips

- Keep the same tone: plain, helpful, about Bangalore clients.
- Don't add prices anywhere except `packages.js`.
- Ask Claude for bigger changes (new pages, layout, design).
