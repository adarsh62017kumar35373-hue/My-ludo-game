const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const fs = require('fs');


const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));

app.get('/admin', (req, res) => {
  const adminFile = path.join(__dirname, 'public', 'admin.html');
  if (fs.existsSync(adminFile)) {
    res.sendFile(adminFile);
  } else {
    res.sendFile(path.join(__dirname, 'public', 'index.html'));
  }
});


const COLORS = ['red', 'green', 'yellow', 'blue'];
const START_OFFSET = [0, 13, 26, 39];
const SAFE_SPOTS = [0, 8, 13, 21, 26, 34, 39, 47];

// अगर आपका कोई अलग Admin ID/Password है, तो यहाँ बदल सकते हैं
const ADMIN_ID = process.env.ADMIN_ID || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || '1234';

let forcedDice = {};
let gameState = createInitialState();

function createInitialState() {
  return {
    players: [null, null, null, null],
    turn: 0,
    diceValue: null,
    hasRolled: false,
    started: false,
    winner: null,
    consecutiveSixes: 0
  };
}

function getNextTurn(current) {
  for (let i = 1; i <= 4; i++) {
    const next = (current + i) % 4;
    if (gameState.players[next] !== null) {
      return next;
    }
  }
  return current;
}

function nextTurn() {
  gameState.turn = getNextTurn(gameState.turn);
  gameState.consecutiveSixes = 0;
}

function hasAnyValidMove(player, dice) {
  return player.tokens.some(pos => {
    if (pos === -1) return dice === 6;
    return pos >= 0 && pos + dice <= 56;
  });
}

io.on('connection', (socket) => {
  socket.playerIndex = -1;
  socket.isAdmin = false;

  // 1. Login
  socket.on('login', ({ role, name, preferredColor, adminId, adminPass }) => {
    if (role === 'admin') {
      if (adminId !== ADMIN_ID || adminPass !== ADMIN_PASS) {
        return socket.emit('loginError', 'गलत Admin ID या Password!');
      }
      socket.isAdmin = true;
      socket.playerIndex = -1;
      socket.emit('loginSuccess', { playerIndex: -1, isAdmin: true });
      socket.emit('adminForcedState', forcedDice);
      socket.emit('gameState', gameState);
      return;
    }

    const playerName = (name || '').trim();
    if (!playerName) {
      return socket.emit('loginError', 'कृपया अपना नाम दर्ज करें!');
    }

    if (gameState.started) {
      return socket.emit('loginError', 'गेम पहले ही शुरू हो चुका है!');
    }

    let slot = COLORS.indexOf(preferredColor);
    if (slot === -1 || gameState.players[slot] !== null) {
      slot = gameState.players.findIndex(p => p === null);
    }

    if (slot === -1) {
      return socket.emit('loginError', 'रूम भर चुका है (अधिकतम 4 खिलाड़ी)!');
    }

    gameState.players[slot] = {
      id: socket.id,
      name: playerName,
      color: COLORS[slot],
      tokens: [-1, -1, -1, -1]
    };

    socket.playerIndex = slot;
    socket.emit('loginSuccess', { playerIndex: slot, isAdmin: false });
    io.emit('message', `${playerName} (${COLORS[slot].toUpperCase()}) गेम में जुड़ गए!`);
    io.emit('gameState', gameState);
  });

  // 2. Start Game
  socket.on('startGame', () => {
    const activeCount = gameState.players.filter(p => p !== null).length;
    if (activeCount < 2) {
      return socket.emit('message', 'गेम शुरू करने के लिए कम से कम 2 खिलाड़ी चाहिए!');
    }
    if (gameState.started) return;

    gameState.started = true;
    gameState.winner = null;
    gameState.hasRolled = false;
    gameState.diceValue = null;
    gameState.consecutiveSixes = 0;
    gameState.turn = gameState.players.findIndex(p => p !== null);

    io.emit('message', 'गेम शुरू हो गया!');
    io.emit('gameState', gameState);
  });

  // 3. Roll Dice (लगातार तीन 6 के नियम के साथ)
  socket.on('rollDice', () => {
    const pIdx = socket.playerIndex;
    if (!gameState.started || gameState.winner || pIdx !== gameState.turn || gameState.hasRolled) {
      return;
    }

    const player = gameState.players[pIdx];
    if (!player) return;

    const dice = forcedDice[pIdx] || (Math.floor(Math.random() * 6) + 1);
    gameState.diceValue = dice;

    // लगातार तीन 6 चेक करें
    if (dice === 6) {
      gameState.consecutiveSixes++;
      if (gameState.consecutiveSixes === 3) {
        gameState.hasRolled = false;
        io.emit('message', `${player.name} के लगातार तीन 6 आ गए! बारी कैंसल।`);
        nextTurn();
        io.emit('gameState', gameState);
        return;
      }
    } else {
      gameState.consecutiveSixes = 0;
    }

    // चेक करें कि कोई चाल संभव है या नहीं
    if (!hasAnyValidMove(player, dice)) {
      gameState.hasRolled = false;
      io.emit('message', `${player.name} को ${dice} आया, कोई चाल नहीं।`);
      nextTurn();
      io.emit('gameState', gameState);
      return;
    }

    gameState.hasRolled = true;
    io.emit('gameState', gameState);
  });

  // 4. Move Token
  socket.on('moveToken', (tIdx) => {
    const pIdx = socket.playerIndex;
    if (!gameState.started || gameState.winner || pIdx !== gameState.turn || !gameState.hasRolled) {
      return;
    }

    const player = gameState.players[pIdx];
    if (!player || tIdx < 0 || tIdx > 3) return;

    const currentPos = player.tokens[tIdx];
    const dice = gameState.diceValue;

    let newPos = currentPos;
    if (currentPos === -1) {
      if (dice !== 6) return;
      newPos = 0;
    } else {
      if (currentPos + dice > 56) return;
      newPos = currentPos + dice;
    }

    player.tokens[tIdx] = newPos;

    // दूसरी गोटी काटने (Capture) का चेक
    let captured = false;
    if (newPos >= 0 && newPos <= 50) {
      const globalPos = (START_OFFSET[pIdx] + newPos) % 52;
      if (!SAFE_SPOTS.includes(globalPos)) {
        gameState.players.forEach((other, oIdx) => {
          if (!other || oIdx === pIdx) return;
          other.tokens.forEach((oPos, otIdx) => {
            if (oPos >= 0 && oPos <= 50) {
              const otherGlobal = (START_OFFSET[oIdx] + oPos) % 52;
              if (otherGlobal === globalPos) {
                other.tokens[otIdx] = -1;
                captured = true;
                io.emit('message', `${player.name} ने ${other.name} की गोटी काट दी!`);
              }
            }
          });
        });
      }
    }

    const reachedHome = (newPos === 56);

    // जीत (Winner) का चेक
    if (player.tokens.every(pos => pos === 56)) {
      gameState.winner = player.name;
      gameState.hasRolled = false;
      io.emit('message', `🏆 ${player.name} गेम जीत गए!`);
      io.emit('gameState', gameState);
      return;
    }

    gameState.hasRolled = false;

    // 6 आने, गोटी काटने, या घर पहुँचने पर दोबारा बारी
    if (dice === 6 || captured || reachedHome) {
      if (captured || reachedHome) {
        gameState.consecutiveSixes = 0;
      }
    } else {
      nextTurn();
    }

    io.emit('gameState', gameState);
  });

  // 5. Admin: Set Forced Dice
  socket.on('setForcedDice', ({ targetIndex, value }) => {
    if (!socket.isAdmin) return;
    if (value === null) {
      delete forcedDice[targetIndex];
    } else {
      forcedDice[targetIndex] = value;
    }
    io.emit('adminForcedState', forcedDice);
  });

  // 6. Reset Game
  socket.on('resetGame', () => {
    forcedDice = {};
    gameState.players.forEach(p => {
      if (p) p.tokens = [-1, -1, -1, -1];
    });
    gameState.started = false;
    gameState.winner = null;
    gameState.diceValue = null;
    gameState.hasRolled = false;
    gameState.consecutiveSixes = 0;
    gameState.turn = 0;

    io.emit('message', 'गेम रीसेट कर दिया गया है!');
    io.emit('adminForcedState', forcedDice);
    io.emit('gameState', gameState);
  });

  // 7. Disconnect
  socket.on('disconnect', () => {
    const pIdx = socket.playerIndex;
    if (pIdx !== -1 && gameState.players[pIdx] && gameState.players[pIdx].id === socket.id) {
      const leftName = gameState.players[pIdx].name;
      gameState.players[pIdx] = null;
      delete forcedDice[pIdx];

      const remaining = gameState.players.filter(p => p !== null);
      if (remaining.length === 0) {
        gameState = createInitialState();
      } else if (gameState.started && gameState.turn === pIdx) {
        gameState.hasRolled = false;
        nextTurn();
      }

      io.emit('message', `${leftName} गेम से बाहर हो गए।`);
      io.emit('gameState', gameState);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Ludo server running on port ${PORT}`);
});
