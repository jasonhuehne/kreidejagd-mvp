<!--
Blog-Entwurf (Admin > Blog > New post). Felder:
Title:   3 games you can make on Hostjam (and what they can't do yet)
Slug:    three-games-you-can-make
Excerpt: A party quiz on the TV, a team game with timers and votes, and a solo game with a high score list. Here's how each one works, which building blocks it uses, and where the limits are.
Cover:   /img/blog/cover.png (wird oben im Artikel und als Link-Vorschaubild gezeigt; nicht zusätzlich in den Text)
Body:    alles unter der Linie "BODY" (ohne diesen Kommentar)
-->
<!-- BODY -->
You've got an idea for a game. Cool! But what kind of game actually works on Hostjam? Here are three very different examples, from "everyone plays on their phone" to "just you against the high score list". For each one you'll see which building blocks it uses, what to tell your AI, and where the limits are.

Good news first: you don't have to code any of this yourself. Your AI chat (Claude, ChatGPT, Gemini …) already knows the building blocks. You just say what you want.

## 1. Party quiz: one screen, everyone on their phone

**The idea:** You open the game on a TV or laptop. Your friends grab their phones, type the code from the screen (or scan the QR code) and they're in. The big screen shows the question, the phones are the answer buttons. Everyone has 15 seconds. Then the screen shows who was right.

![A TV shows a quiz with a join code and QR code, three phones are used as answer buttons](/img/blog/party-screen-phones.svg)

**Building blocks it uses:**

- **Screen + phones:** the TV is the "screen", it shows the code and the QR code and runs the game. It doesn't count as a player. (`Multiplayer.join({ as: "screen" })`)
- **Join code + QR:** players open the join page shown on the screen and type 5 letters, or just scan. No app, no account.
- **Timer:** the same countdown on every phone, even if someone's phone was asleep for a moment. (`room.startTimer("answer", 15)`)
- **Answers + votes:** everyone answers in secret, nobody sees the others until the reveal. (`room.submit`, `room.reveal`)
- **Shared random:** questions come in the same shuffled order on every device. (`room.shuffle`)

**Tell your AI:**

> Make a quiz party game for Hostjam. The TV shows the questions, the join code and a QR code. Players answer on their phones with 4 big buttons, 15 seconds per question. After each question, show who was right and the scores.

**Good to know:**

- Keep the screen open, it runs the game. If the tab closes by accident, open it again with the same code and it takes over again.
- A room is made for a group of friends or a class party, not for a whole school hall. If your game allows it, extra people can join as spectators and just watch.
- Phones that lock for a moment are fine: players come back with the same name and score.

## 2. Team game: rounds, timers, secret roles and votes

**The idea:** Two teams, Fox against Owl. Each round one player gets a secret word and has 30 seconds to draw it. Their team guesses in the chat. After every round everyone votes for the best drawing. Most points after 5 rounds wins.

![Two teams, a shared 30 second timer, a hidden role card and a vote with results](/img/blog/rounds-teams-votes.svg)

**Building blocks it uses:**

- **Teams:** the host splits everyone into teams, or players pick one. (`room.makeTeams()`, `room.joinTeam("fox")`)
- **Turn order:** one player after the other, and the game knows whose turn it is. (`room.setTurnOrder()`, `room.isMyTurn`)
- **Secret info:** only the drawer sees the word. Works the same for spy and impostor games. (`room.setSecret`)
- **Timer:** 30 seconds per round, the same for everyone. (`room.startTimer("round", 30)`)
- **Votes:** everyone votes, then the results show up all at once. (`room.vote`, `room.tally`)
- **Chat:** a small chat window with a report button, and the host can mute or remove players. (`Multiplayer.chatBox(room)`)
- **Lobby:** everyone waits in the lobby, the host presses Start. (`Multiplayer.lobby()`)

**Tell your AI:**

> Make a drawing and guessing game for Hostjam with two teams. Each round one player gets a secret word and draws it in 30 seconds while their team guesses in the chat. Then everyone votes for the best drawing. Use the Hostjam lobby, teams, turn order, timer, secret info and votes.

**Good to know:**

- Rounds, turns and votes are the sweet spot for Hostjam. A drawing is fine as long as it's small (simple lines, not a giant painting).
- You can change things like round time, team count or chat rules later on your game's edit page under **Game settings**, without touching the code.
- If the host leaves, someone else becomes host automatically and the game keeps going.
- The chat is filtered and players can report messages. Still: be nice, the game has a public link.

## 3. Solo game with a high score list

**The idea:** A jump and run, a reaction test, a puzzle. You play alone, but at the end your score lands on a list that everyone who plays the game can see. "Beat my score" is the oldest multiplayer trick in the book.

![A jump and run game with a score next to a top scores list](/img/blog/solo-leaderboard.svg)

**Building blocks it uses:**

- **Leaderboard:** players type a name, the best score per name stays on the list. No account needed. (`Multiplayer.leaderboard("main")`)
- **Ready-made list:** a top 10 that takes on your game's colors by itself. (`Multiplayer.leaderboardBox("main")`)
- **No room needed:** a game without lobby or room counts as a singleplayer game. That gives it more space for pictures, music and sounds.

**Tell your AI:**

> Make a jump and run for Hostjam where you collect stars and dodge blocks. At the end, send the score to the Hostjam leaderboard and show the top 10. It has to work on phones with buttons on the screen.

**Good to know:**

- Scores come from the player's browser. Someone who knows how could fake one, so **don't promise real prizes** for first place.
- Progress isn't saved between visits for sure. If you close the game, your level and coins might be gone next time. The high score list stays.
- In your game's **Game settings** you choose whether the list counts for everyone forever or only for the current lobby.

## What Hostjam can't do (yet)

![Four things Hostjam games can't do yet: fast action, saved progress, cheat-proof scores, huge rooms](/img/blog/limits.svg)

Better you hear it from us than find out after an hour of building:

- **No fast action games.** Shooters, racing with crashes or fighting games need every millisecond. On Hostjam a message takes a short moment to arrive, which is fine for quizzes and turns, but feels laggy in a shooter. Ask your AI for a turn-based or slower version instead (a "who's fastest" buzzer works great, a real-time shooter doesn't).
- **No saved progress.** There are no player accounts in games, and the browser may forget what the game stored. Design games that are fun in one session.
- **No cheat-proof scores.** High score lists are for fun, not for prizes.
- **No huge rooms.** A room fits a group of friends or a class. Bigger crowds can watch as spectators, and a game can open more than one lobby.
- **Rooms don't live forever.** If nobody does anything for a while, the room closes. Chat and answers aren't kept after that.
- **No server code.** Your game is HTML, JavaScript, pictures and sounds. The game logic runs in the players' browsers, Hostjam just connects everyone.

If you hit a limit, Hostjam shows a friendly message, and your AI can usually find a way around it. We're in beta and a lot is still growing. If something's missing for your idea, tell us with the **Feedback** button.

## Your turn

Pick one of the three, copy the "Tell your AI" text into your chat, change it until it's *your* game, and put it online. [Make your first game →](/make)
