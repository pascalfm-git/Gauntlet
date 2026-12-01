# Gauntlet

A courtside pickleball runner with **Gauntlet**, **King of the Hill**, and **Ladder** modes. Seed players, set courts, mark winners each round, and optionally start a finish clock when the first court is done.

## Try it online

GitHub Pages hosts the app as a single-device site (each browser keeps its own session):

**https://pascalfm-git.github.io/Gauntlet/**

For phones on the same Wi‑Fi to share one live session, use the local sync server below.

You can also **Export / import session** from the setup screen or Players panel to download a JSON file (players, scores, and match history) and load it on another device.

## Share live on your Wi‑Fi

1. On the host PC, double-click **`start.bat`** (approve Administrator once so Windows Firewall allows port 8765).
2. Use the **Phones on Wi‑Fi** URL it prints, for example `http://192.168.1.147:8765/`.
3. Open that same URL on other phones/laptops on the **same Wi‑Fi**.

Everyone who opens that link shares the **same live session**.

### If phones still cannot connect

- Confirm you are using the Wi‑Fi address (usually `192.168.…`), not `127.0.0.1` and not a `100.…` Tailscale address
- Keep `start.bat` / `server.py` running on the host
- Make sure guest/phone Wi‑Fi is not “guest network” / client isolation
- Optional: in Windows, set your Wi‑Fi network to **Private** (Settings → Network → Wi‑Fi → your network)

You can also run `py -u server.py` after the firewall rule exists.

## Single device (no sync)

Open `index.html` in a browser, or:

```bash
py -m http.server 8765
```

That serves the files only. Each browser keeps its own local copy.

## How movement works

1. Round 1 fills courts in seed order. Court 1 gets seeds 1–4, paired 1st & 4th vs 2nd & 3rd.
2. After each round, players are reseeded by win percentage, then average point margin, then original seed.
3. The top four go to Court 1, the next four to Court 2, and so on.
4. Extra players sit out; the bench rotates so game counts stay even.
5. Standings use win percentage. Enter scores if you want point margin to break ties.
