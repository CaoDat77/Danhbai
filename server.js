const { Server } = require('socket.io');
const http = require('http').createServer();

const io = new Server(http, {
  cors: {
    origin: "*", // Cho phép tất cả cho test, sau giới hạn Vercel domain
    methods: ["GET", "POST"]
  }
});

let rooms = {};

io.on('connection', (socket) => {
  console.log('A user connected:', socket.id);

  socket.on('createRoom', (username) => {
    const roomId = Math.random().toString(36).substring(2, 8);
    rooms[roomId] = {
      players: [{ id: socket.id, username, balance: 1000, hand: [], bet: 0, folded: false }],
      pot: 0,
      currentTurn: 0,
      bettingRound: 0,
      currentBet: 0,
      gameStarted: false
    };
    socket.join(roomId);
    socket.emit('roomCreated', { roomId });
  });

  socket.on('joinRoom', ({ roomId, username }) => {
    if (rooms[roomId] && rooms[roomId].players.length < 4) { // Giới hạn 4 người như ảnh
      rooms[roomId].players.push({ id: socket.id, username, balance: 1000, hand: [], bet: 0, folded: false });
      socket.join(roomId);
      io.to(roomId).emit('updatePlayers', getPublicPlayers(roomId));
      if (rooms[roomId].players.length >= 2 && !rooms[roomId].gameStarted) {
        startGame(roomId);
      }
    } else {
      socket.emit('joinError', 'Phòng đầy hoặc không tồn tại!');
    }
  });

  socket.on('action', ({ roomId, type, amount = 0 }) => {
    const room = rooms[roomId];
    if (room && room.players[room.currentTurn].id === socket.id && !room.players[room.currentTurn].folded) {
      const player = room.players[room.currentTurn];
      let toCall = room.currentBet - player.bet;

      if (type === 'fold') {
        player.folded = true;
      } else if (type === 'check' && toCall === 0) {
        // Valid
      } else if (type === 'call' && toCall > 0) {
        amount = toCall;
        if (amount > player.balance) amount = player.balance;
        player.balance -= amount;
        player.bet += amount;
        room.pot += amount;
      } else if (type === 'raise') {
        if (amount < toCall + room.currentBet) return;
        if (amount > player.balance) amount = player.balance;
        player.balance -= amount;
        player.bet += amount;
        room.pot += amount;
        room.currentBet = player.bet;
      } else {
        return;
      }

      nextTurn(roomId);
      io.to(roomId).emit('updateGame', getGameState(roomId));
    }
  });

  socket.on('disconnect', () => {
    for (let roomId in rooms) {
      rooms[roomId].players = rooms[roomId].players.filter(p => p.id !== socket.id);
      if (rooms[roomId].players.length < 2) {
        delete rooms[roomId];
      } else {
        io.to(roomId).emit('updatePlayers', getPublicPlayers(roomId));
      }
    }
  });
});

function startGame(roomId) {
  const room = rooms[roomId];
  room.gameStarted = true;
  const deck = shuffleDeck(createDeck());

  const ante = 10;
  room.players.forEach(p => {
    p.bet = ante;
    p.balance -= ante;
    room.pot += ante;
  });

  room.players.forEach(p => {
    p.hand = dealCards(deck, 3);
    p.folded = false;
  });

  room.bettingRound = 1;
  room.currentTurn = 0;
  room.currentBet = 0;

  io.to(roomId).emit('gameStarted', getGameState(roomId));
}

function nextTurn(roomId) {
  const room = rooms[roomId];
  let activePlayers = room.players.filter(p => !p.folded).length;
  if (activePlayers <= 1) {
    endGame(roomId);
    return;
  }

  do {
    room.currentTurn = (room.currentTurn + 1) % room.players.length;
  } while (room.players[room.currentTurn].folded);

  const allCalled = room.players.every(p => p.folded || p.bet === room.currentBet);
  if (allCalled) {
    room.players.forEach(p => { if (!p.folded) p.bet = 0; });
    room.currentBet = 0;
    room.bettingRound++;
    if (room.bettingRound > 3) {
      endGame(roomId);
      return;
    }
  }
}

function endGame(roomId) {
  const room = rooms[roomId];
  const activePlayers = room.players.filter(p => !p.folded);
  if (activePlayers.length === 1) {
    activePlayers[0].balance += room.pot;
  } else {
    const evals = activePlayers.map(p => ({ player: p, eval: evaluateHand(p.hand) }));
    evals.sort((a, b) => compareHands(b.eval, a.eval));
    const winner = evals[0].player;
    winner.balance += room.pot;
  }
  io.to(roomId).emit('gameEnded', getGameState(roomId));
  setTimeout(() => resetGame(roomId), 10000);
}

function resetGame(roomId) {
  if (rooms[roomId]) {
    rooms[roomId].gameStarted = false;
    rooms[roomId].pot = 0;
    rooms[roomId].players.forEach(p => {
      p.hand = [];
      p.bet = 0;
      p.folded = false;
    });
    io.to(roomId).emit('gameReset', 'Trò chơi đã reset.');
  }
}

function getPublicPlayers(roomId) {
  return rooms[roomId].players.map(p => ({ username: p.username, balance: p.balance, folded: p.folded }));
}

function getGameState(roomId) {
  const room = rooms[roomId];
  return {
    players: room.players.map(p => ({
      username: p.username,
      balance: p.balance,
      bet: p.bet,
      folded: p.folded,
      hand: p.username === currentPlayer ? p.hand : [] // Ẩn hand người khác
    })),
    pot: room.pot,
    currentTurn: room.currentTurn,
    bettingRound: room.bettingRound,
    currentBet: room.currentBet
  };
}

// Logic bộ bài và đánh giá tay bài (giữ nguyên từ trước)
function createDeck() {
  const suits = ['hearts', 'diamonds', 'clubs', 'spades'];
  const ranks = ['2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K', 'A'];
  const deck = [];
  for (let suit of suits) {
    for (let rank of ranks) {
      deck.push({ suit, rank });
    }
  }
  return deck;
}

function shuffleDeck(deck) {
  const shuffled = [...deck];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function dealCards(deck, num) {
  return deck.splice(0, num);
}

// Đánh giá tay bài Liêng
function getRankValue(card) {
  const rankMap = { '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '10': 10, 'J': 11, 'Q': 12, 'K': 13, 'A': 14 };
  return rankMap[card.rank];
}

function getPointValue(card) {
  const rank = card.rank;
  if (rank === 'A') return 1;
  if (['10', 'J', 'Q', 'K'].includes(rank)) return 0;
  return parseInt(rank);
}

function getSuitValue(suit) {
  const suitMap = { 'spades': 0, 'clubs': 1, 'hearts': 2, 'diamonds': 3 };
  return suitMap[suit];
}

function sortHand(hand) {
  return hand.slice().sort((a, b) => getRankValue(a) - getRankValue(b));
}

function isLieng(hand) {
  const sorted = sortHand(hand);
  const values = sorted.map(getRankValue);
  if (values[1] === values[0] + 1 && values[2] === values[1] + 1) return true;
  if (values[0] === 2 && values[1] === 3 && values[2] === 14) return true;
  return false;
}

function getLiengValue(hand) {
  const sorted = sortHand(hand);
  const values = sorted.map(getRankValue);
  if (values[0] === 2 && values[1] === 3 && values[2] === 14) return 3;
  return values[2];
}

function isSap(hand) {
  return hand.every(card => card.rank === hand[0].rank);
}

function isAnh(hand) {
  const ranks = hand.map(card => getRankValue(card)).sort();
  return ranks[0] === 11 && ranks[1] === 12 && ranks[2] === 13;
}

function getPoints(hand) {
  const total = hand.reduce((sum, card) => sum + getPointValue(card), 0);
  return total % 10 || 0;
}

function getHighCard(hand) {
  return Math.max(...hand.map(getRankValue));
}

function getHighSuit(hand) {
  const sortedByRank = sortHand(hand);
  const highCard = sortedByRank[sortedByRank.length - 1];
  return getSuitValue(highCard.suit);
}

function evaluateHand(hand) {
  const sorted = sortHand(hand);
  if (isSap(hand)) {
    return {
      type: 'sap',
      value: getRankValue(hand[0]),
      highCard: 0,
      highSuit: 0,
      description: `Sáp ${hand[0].rank}`
    };
  }
  if (isLieng(hand)) {
    return {
      type: 'lieng',
      value: getLiengValue(hand),
      highCard: getHighCard(hand),
      highSuit: getHighSuit(hand),
      description: `Liêng ${sorted.map(c => c.rank).join('-')}`
    };
  }
  if (isAnh(hand)) {
    return {
      type: 'anh',
      value: 0,
      highCard: getHighCard(hand),
      highSuit: getHighSuit(hand),
      description: 'Ảnh (J-Q-K)'
    };
  }
  return {
    type: 'points',
    value: getPoints(hand),
    highCard: getHighCard(hand),
    highSuit: getHighSuit(hand),
    description: `${getPoints(hand)} điểm`
  };
}

function compareHands(eval1, eval2) {
  const typeOrder = { sap: 4, lieng: 3, anh: 2, points: 1 };
  if (typeOrder[eval1.type] > typeOrder[eval2.type]) return 1;
  if (typeOrder[eval1.type] < typeOrder[eval2.type]) return -1;
  if (eval1.value > eval2.value) return 1;
  if (eval1.value < eval2.value) return -1;
  if (eval1.highCard > eval2.highCard) return 1;
  if (eval1.highCard < eval2.highCard) return -1;
  if (eval1.highSuit > eval2.highSuit) return 1;
  if (eval1.highSuit < eval2.highSuit) return -1;
  return 0;
}