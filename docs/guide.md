# User guide

## Ship settings

Hover over your portrait or press ↓ on it to set mass, align time, warp speed and maximum velocity for this pilot and ship. Use for routes follows that pilot. Clear Follow ship changes in the route planner to keep a fixed set of values. Routes always use cold mass.

## Rolling

Choose Always Hot, Always Cold or Ask for an individual ship. Ask records cold mass immediately. Confirm each detected jump or the displayed group later. One choice updates the same jump across your maps. A round trip between location samples can still be missed.

To close a hole, select the connection and click Roll hole. Check the characters who take part: those online with Roller on for their ship are checked already. Set the side where everyone should end up. HOLR lists the next jumps with the pilot, direction and Cold or Hot mass, and leaves out ships too heavy for the hole. It uses only your own characters, but counts the recorded jumps of everyone. Always Hot and Always Cold limit the plan to that mass, so use Ask to let it combine both.

The real capacity of a hole differs from the catalog by up to 10%. Near 50% and 10% the jump log cannot tell the state, so HOLR marks it with a question mark and asks how the hole looks in the game. Your answer wins over the log and makes the estimate more accurate. Click Closed when the hole is gone.

The plan never sends a pilot out if the hole might close behind them. If your ships cannot finish it this way, HOLR shows the chance of closing or says that you need a heavy interdictor (HIC). A HIC is planned to go out with Zero-Point Mass Entanglers active and return hot.

## Empty branches

Admins can enable automatic removal in Map settings. When a hole collapses from mass or expires, HOLR checks both sides. It archives the empty side only if the other has a pinned system or a tracked pilot. A branch with pilots inside stays on the map, and so does a branch you cut off by deleting the connection yourself. Offline pilots count at their last known location. Trade hubs and route destinations have no special protection. Restore the group from Deleted systems, or correct the jump mass in the audit log to restore it if the hole reopens.

## Free layout

Right-click a pinned system and choose **Arrange chain**. Pick a tree direction to arrange its branches and keep new systems growing in that direction. Pins, shared junctions and other chains stay in place. Each chain's direction is saved in this browser.

You can still drag individual cards. Changes to the tree can rearrange them again. Choose **Manual** to stop automatic arrangement and keep the current positions.

## Themes

Open the map display settings (the gear below the map) to pick a palette. **Wanderer** repeats the colors, dotted background and card style of the default Wanderer map theme.

On a wormhole connection the outer color shows time: neutral for a stable hole, purple for 4 hours, magenta for 1 hour. The inner color shows mass: neutral for Fresh, yellow or orange for Half, red for Verge. Labels and buttons use matching colors.

**Customize colors** opens an editor beside the map. It covers the universe background, orbits, cards, statuses, classes, security, effects, connections, routes, factions and the rest of the interface. The Shape section sets the background pattern, card corners and line styles. The first change to a built-in palette creates your own copy. Hex values accept opacity, for example `#03080dc4`. The arrow beside a color restores the value of the base palette.

**Export** saves the theme as a JSON file with every color. **Import** adds a theme from such a file. Themes are stored in this browser.

**Faction fill** in the Factions section marks systems in Amarr, Caldari, Gallente and Minmatar regions with a picture or with a color you choose. Khanid and Derelik count as Amarr. It is on by default only in the Wanderer palette.

## Guest access

In **Map access**, select **Guest** for a character or corporation. A separate dialog opens where you can choose **No access**, **View** or **Edit** for each pinned chain. Use the gear beside the role to reopen it. Changes save immediately. New guests start with no chains. A personal role takes precedence over the corporation role. Removing it restores the corporation grant.

- **View** includes the chain's systems, signatures, visible pilots, connections, passages and routes.
- **Edit** also allows updates and exploration from that chain. A new system discovered by a guest inherits only the origins they can edit.
- Shared systems use the highest permission across their origins. Editing a connection requires both endpoints and an editable common origin when one exists. Removing a system requires edit access to all its origins and neighbors.
- Only members and administrators can open map-wide history, activity and deleted systems. Administrators manage pins, origins and grants.

An unpinned chain loses its grants. A disconnected branch keeps its origins until you pin a system in it: then the whole branch moves to the new chain, and guests of the old chain lose access to it. To move several systems at once, select them with Shift and a rectangle, right-click the selection and choose a chain. For older maps, HOLR initially assigns reachable systems to the nearest pins by jump count, including ties. Review **Chain origins** in a system's context menu before inviting guests. The eye in the chain list only changes your own map display.
