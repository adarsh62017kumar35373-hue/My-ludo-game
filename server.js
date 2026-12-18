const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));


app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});


// एडमिन लॉग इन डिटेल्स (आप इन्हें यहाँ से बदल सकते हैं)
const ADMIN_ID = 'admin';
const ADMIN_PASS = 'admin123';

const COLORS = ['red', 'green', 'yellow', 'blue'];
const START_OFFSET = [0, 13, 26, 39];
const SAFE_SPOTS = [0, 8, 13, 21, 26, 34, 39, 47];

// गेम स्टेट
let game = {
  players: [null, null, null, null], // 4 स्लॉट
  turn: 0,
  diceValue: null,
  hasRolled: false,
  started: false,
  winner: null,
  forcedDice: {} // एडमिन द्वारा सेट किए गए नंबर: { playerIndex: number }
};

function getPublicState() {
  return {
    players: game.players.map(p => p ? {
      name: p.name,
      color: p.color,
      tokens: p.tokens,
      isAdmin: p.isAdmin
    } : null),
    turn: game.turn,
    diceValue: game.diceValue,
    hasRolled: game.hasRolled,
    started: game.started,
    winner: game.winner
  };
}

function getNextActiveTurn(current) {
  for (let i = 1; i <= 4; i++) {
    const next = (current + i) % 4;
    if (game.players[next]) return next;
  }
  return current;
}

function getValidTokens(player, dice) {
  const valid = [];
  player.tokens.forEach((pos, idx) => {
    if (pos === -1 && dice === 6) valid.push(idx);
    else if (pos >= 0 && pos + dice <= 56) valid.push(idx);
  });
  return valid;
}

io.on('connection', (socket) => {
  // लॉग इन और गेम जॉइन करना
    socket.on('login', ({ role, name, adminId, adminPass, preferredColor }) => {

    let isAdmin = false;
    let displayName = name ? name.trim() : '';

        if (role === 'admin') {
      if (adminId !== ADMIN_ID || adminPass !== ADMIN_PASS) {
        return socket.emit('loginError', 'गलत Admin ID या Password!');
      }
      socket.isAdmin = true;
      socket.join('admins'); // एडमिन अलग रूम में रहेगा, 4 खिलाड़ियों की सीट नहीं लेगा
      socket.emit('loginSuccess', { isAdmin: true });
      socket.emit('gameState', getPublicState());
      socket.emit('adminForcedState', game.forcedDice);
      return;
    } else {
      if (!displayName) {
        return socket.emit('loginError', 'कृपया अपना नाम लिखें!');
      }
    }

        // खिलाड़ी के चुने हुए रंग का स्लॉट ढूँढना (अगर खाली हो तो)
    let slotIndex = -1;
    if (preferredColor) {
      const requestedIdx = COLORS.indexOf(preferredColor);
      if (requestedIdx !== -1 && game.players[requestedIdx] === null) {
        slotIndex = requestedIdx;
      }
    }
    // अगर पसंद का रंग पहले से किसी ने ले लिया है, तो खाली स्लॉट दें
    if (slotIndex === -1) {
      slotIndex = game.players.findIndex(p => p === null);
    }
    if (slotIndex === -1) {
      return socket.emit('loginError', 'गेम फुल है (4 प्लेयर्स पहले से जुड़े हैं)!');
    }


    game.players[slotIndex] = {
      id: socket.id,
      name: displayName,
      color: COLORS[slotIndex],
      tokens: [-1, -1, -1, -1], // -1 = घर में (base), 0-50 = ट्रैक, 51-55 = होम पाथ, 56 = जीता
      isAdmin
    };

    socket.playerIndex = slotIndex;
    socket.isAdmin = isAdmin;

    socket.emit('loginSuccess', { playerIndex: slotIndex, isAdmin, color: COLORS[slotIndex] });
    io.emit('gameState', getPublicState());
  });

  // गेम शुरू करना (कम से कम 2 प्लेयर होने पर)
  socket.on('startGame', () => {
    const activeCount = game.players.filter(p => p !== null).length;
    if (activeCount < 2) {
      return socket.emit('message', 'गेम शुरू करने के लिए कम से कम 2 प्लेयर चाहिए।');
    }
    game.started = true;
    game.winner = null;
    game.turn = game.players.findIndex(p => p !== null);
    game.diceValue = null;
    game.hasRolled = false;
    io.emit('gameState', getPublicState());
    io.emit('message', 'गेम शुरू हो गया!');
  });

  // एडमिन द्वारा किसी प्लेयर का अगला डाइस नंबर सेट करना
  socket.on('setForcedDice', ({ targetIndex, value }) => {
    if (!socket.isAdmin) return; // सिक्योरिटी चेक: सिर्फ एडमिन कर सकता है
    if (value === null) {
      delete game.forcedDice[targetIndex];
    } else if (value >= 1 && value <= 6) {
      game.forcedDice[targetIndex] = Number(value);
    }
    socket.emit('adminForcedState', game.forcedDice);
  });

  // डाइस रोल करना
  socket.on('rollDice', () => {
    if (!game.started || game.winner !== null) return;
    if (socket.playerIndex !== game.turn || game.hasRolled) return;

    const pIdx = socket.playerIndex;
    let roll;

    // चेक करें कि क्या एडमिन ने इस प्लेयर के लिए कोई नंबर फिक्स किया है
    if (game.forcedDice[pIdx]) {
      roll = game.forcedDice[pIdx];
      delete game.forcedDice[pIdx]; // इस्तेमाल के बाद रीसेट
      // एडमिन को अपडेट भेजें
            io.to('admins').emit('adminForcedState', game.forcedDice);

    } else {
      roll = Math.floor(Math.random() * 6) + 1;
    }

    game.diceValue = roll;
    game.hasRolled = true;

    const player = game.players[pIdx];
    const validTokens = getValidTokens(player, roll);

    io.emit('gameState', getPublicState());

    // अगर कोई भी गोटी नहीं चल सकती, तो टर्न अगले प्लेयर को दें
    if (validTokens.length === 0) {
      setTimeout(() => {
        game.turn = getNextActiveTurn(game.turn);
        game.hasRolled = false;
        game.diceValue = null;
        io.emit('gameState', getPublicState());
      }, 1000);
    }
  });

  // गोटी (Token) चलना
  socket.on('moveToken', (tokenIdx) => {
    if (!game.started || game.winner !== null) return;
    if (socket.playerIndex !== game.turn || !game.hasRolled) return;

    const pIdx = socket.playerIndex;
    const player = game.players[pIdx];
    const dice = game.diceValue;
    const validTokens = getValidTokens(player, dice);

    if (!validTokens.includes(tokenIdx)) return;

    let bonusTurn = (dice === 6);

    if (player.tokens[tokenIdx] === -1) {
      player.tokens[tokenIdx] = 0; // गोटी बाहर निकली
    } else {
      player.tokens[tokenIdx] += dice;
    }

    const newPos = player.tokens[tokenIdx];

    // अगर गोटी होम पहुँच गई
    if (newPos === 56) {
      bonusTurn = true;
      if (player.tokens.every(t => t === 56)) {
        game.winner = player.name;
      }
    }

    // दुश्मन की गोटी काटना (Capture Logic)
    if (newPos >= 0 && newPos <= 50) {
      const globalPos = (START_OFFSET[pIdx] + newPos) % 52;
      if (!SAFE_SPOTS.includes(globalPos)) {
        game.players.forEach((other, otherIdx) => {
          if (other && otherIdx !== pIdx) {
            other.tokens.forEach((oPos, oTokenIdx) => {
              if (oPos >= 0 && oPos <= 50) {
                const otherGlobal = (START_OFFSET[otherIdx] + oPos) % 52;
                if (otherGlobal === globalPos) {
                  other.tokens[oTokenIdx] = -1; // गोटी कट गई!
                  bonusTurn = true;
                  io.emit('message', `${player.name} ने ${other.name} की गोटी काट दी!`);
                }
              }
            });
          }
        });
      }
    }

    if (!bonusTurn && game.winner === null) {
      game.turn = getNextActiveTurn(game.turn);
    }
    game.hasRolled = false;
    game.diceValue = null;

    io.emit('gameState', getPublicState());
  });

  // गेम रीसेट (सिर्फ एडमिन के लिए)
  socket.on('resetGame', () => {
    if (!socket.isAdmin) return;
    game.players.forEach(p => { if (p) p.tokens = [-1, -1, -1, -1]; });
    game.started = false;
    game.winner = null;
    game.hasRolled = false;
    game.diceValue = null;
    game.forcedDice = {};
    io.emit('gameState', getPublicState());
    socket.emit('adminForcedState', game.forcedDice);
  });

  // डिस्कनेक्ट होने पर
  socket.on('disconnect', () => {
    if (socket.playerIndex !== undefined) {
      game.players[socket.playerIndex] = null;
      delete game.forcedDice[socket.playerIndex];
      if (game.turn === socket.playerIndex) {
        game.turn = getNextActiveTurn(game.turn);
        game.hasRolled = false;
      }
      io.emit('gameState', getPublicState());
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Ludo Server चल रहा है: http://localhost:${PORT}`));
