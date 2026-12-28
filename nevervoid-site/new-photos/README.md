# Adding new photos to the website

The easiest way is the website editor (see ../HOW-TO-UPDATE.md). Or put photos
in the folder for the service, and the website adds them by itself
(newest first) a few minutes later.

## How to add photos (on github.com, no software needed)

1. Open the repository on github.com and go to `nevervoid-site/new-photos/`.
2. Open the folder for the service (list below).
3. Click **Add file → Upload files**, drag your photos in (JPG is best,
   full size is fine) and click **Commit changes**.
4. Wait 3–5 minutes. Cloudflare rebuilds the site and the photos appear at
   the top of that service's gallery.

To remove a photo, open it in the folder, click the **…** menu → **Delete
file**, and commit.

## Name the files well: the name becomes the photo's description

Google reads the description (alt text). Use a few words about the photo:

- `linkedin-headshot-for-startup-founder.jpg` → "Linkedin headshot for startup founder"
- `IMG_4821.jpg` → a plain "Professional headshot by Nevervoid Photography, Bangalore"

Or add a file called `captions.txt` in the same folder with one line per photo:

```
IMG_4821.jpg: Startup founder in a navy blazer, LinkedIn headshot in our Bangalore studio
IMG_4822.jpg: Team headshot for a Whitefield IT company, grey backdrop
```

Don't put client names in descriptions unless the client agreed.

## Folders

| Folder | Appears on |
|---|---|
| `headshots` | Headshot photographer page |
| `linkedin-headshots` | LinkedIn headshots page |
| `personal-branding` | Personal branding page |
| `corporate` | Corporate photoshoot page |
| `corporate-events` | Corporate events page |
| `fitness-studio` | Fitness page, Studio tab |
| `fitness-gym` | Fitness page, Gym tab |
| `female-fitness` | Female fitness page |
| `dance` | Dance photography page |
| `maternity` | Maternity page |
| `newborn` | Newborn page |
| `family` | Family portraits page |
| `baby-shower` | Baby shower page |
| `birthday` | Birthday photoshoot page |
| `weddings` | Candid wedding page |
| `couples` | Couples & pre-wedding page |
| `christmas` | Christmas page gallery |
| `food` | Food photography page |

Tips: 5–10 strong photos a month per service beats a big dump. Keep each file
under 25 MB.
