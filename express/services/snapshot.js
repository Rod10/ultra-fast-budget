const Decimal = require("decimal.js");
const {getDaysInMonth} = require("date-fns");
const {
  Snapshot,
  Order,
  Op,
  Portfolio,
} = require("../models/index.js");
const Constants = require("../constants/constants.js");
const OrderDirection = require("../constants/orderdirection.js");
const OrderType = require("../constants/ordertype.js");
const {logger} = require("./logger.js");
const orderSrv = require("./order.js");

const snapshotSrv = {};

snapshotSrv.create = data => {
  logger.debug("Create snapshot for year=[%s] and portfolio==[%s] with data==[%s]", data.year, data.portfolioId, data);
  return Snapshot.create({
    portfolioId: data.portfolioId,
    year: data.year,
    startBalance: data.startBalance,
    endBalance: data.endBalance,
    totalGain: data.totalGain,
    netGain: data.netGain,
    interestGain: data.interestGain,
    dividendGain: data.dividendGain,
  });
};

snapshotSrv.getOneByPortfolio = (portfolioId, year) => {
  logger.debug("Get one snapshot for portfolio=[%s] and year=[%s]", portfolioId, year);
  return Snapshot.findAndCountAll({
    where: {
      portfolioId,
      year,
    },
  });
};

snapshotSrv.getByYear = query => {
  logger.debug("Get one snapshot for portfolio=[%s] and year=[%s]", query.portfolioId, query.year);
  let year = new Date(query.year).getFullYear();
  if (year === new Date().getFullYear()) year = new Decimal(year).minus(1);
  const where = {[Op.and]: [{year}]};
  const condition = where[Op.and][0];
  if ("portfolioId" in query) condition.portfolioId = query.portfolioId;
  return Snapshot.findAndCountAll({where});
};

const completeYear = (months, year) => {
  let previousLiquidity = 0;

  return months.map((monthData, monthIndex) => {
    // Nombre réel de jours dans le mois
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();

    // Indexer les données existantes par jour
    const existingDays = new Map(
      monthData.map(entry => [entry.day, entry])
    );

    const completedMonth = [];

    for (let dayIndex = 1; dayIndex <= daysInMonth; dayIndex++) {
      const existingEntry = existingDays.get(dayIndex);

      if (existingEntry) {
        // On conserve intégralement les données existantes
        completedMonth.push(existingEntry);

        // Mise à jour de la liquidité de référence
        previousLiquidity = existingEntry.liquidity;
      } else {
        // Création du jour manquant
        completedMonth.push({
          day: dayIndex,
          month: monthIndex,
          liquidity: previousLiquidity,
          gains: 0,
          events: [],
        });
      }
    }

    return completedMonth;
  });
};

snapshotSrv.simulate = async (userId, data, query) => {
  logger.debug("Snapshot simulate with data=[%s]", data);
  const header = {
    startBalance: 0,
    endBalance: 0,
    totalGain: 0,
    netGain: 0,
    interestGain: 0,
    dividendGain: 0,
  };

  const year = new Date(query.year).getFullYear();
  const currentYear = new Date().getFullYear();

  // On conserve les 12 mois, même lorsqu'ils sont vides.
  const monthsData = Array.from({length: 12}, () => []);

  // Le snapshot historique ne concerne que les années passées.
  if (year < currentYear) {
    let balance = new Decimal(header.startBalance);
    for (const row of data.rows) {
      header.startBalance = new Decimal(header.startBalance).add(row.startBalance)
        .toFixed(Constants.DECIMAL);
      header.endBalance = new Decimal(header.endBalance).add(row.endBalance)
        .toFixed(Constants.DECIMAL);
      header.totalGain = new Decimal(header.totalGain).add(row.totalGain)
        .toFixed(Constants.DECIMAL);
      header.netGain = new Decimal(header.netGain).add(row.netGain)
        .toFixed(Constants.DECIMAL);
      header.interestGain = new Decimal(header.interestGain).add(row.interestGain)
        .toFixed(Constants.DECIMAL);
      header.dividendGain = new Decimal(header.dividendGain).add(row.dividendGain)
        .toFixed(Constants.DECIMAL);

      const orders = await orderSrv.getAllByPortfolioForSnapshot(
        userId,
        row.portfolioId,
        new Date(year, 0, 1),
      );

      // Trier les commandes par date croissante.
      const sortedOrders = [...orders.rows].sort(
        (a, b) => new Date(a.receivedAt).getTime()
          - new Date(b.receivedAt).getTime(),
      );

      for (const order of sortedOrders) {
        const date = new Date(order.receivedAt);
        // Ignorer les commandes qui ne concernent pas l'année demandée.
        if (date.getFullYear() !== year) {
          continue;
        }

        const monthIndex = date.getMonth(); // 0 = janvier
        const day = date.getDate(); // 1 à 31

        const monthData = monthsData[monthIndex];

        // Une seule entrée par jour et par mois.
        let dayData = monthData.find(
          item => item.day === day,
        );

        if (!dayData) {
          dayData = {
            day,
            month: monthIndex,
            liquidity: 0,
            gains: 0,
            events: [],
          };

          monthData.push(dayData);
        }

        if (order.type === OrderType.INTEREST
          || order.type === OrderType.DIVIDEND
          || order.type === OrderType.WITHDRAW
          || order.type === OrderType.DEPOSIT
          || (order.type === OrderType.ORDER && order.side === "SELL")) {
          balance = new Decimal(balance)
            .add(order.investedAmount);
          dayData.gains = new Decimal(dayData.gains).add(order.investedAmount)
            .toFixed(Constants.DECIMAL);
        } else if (order.type === OrderType.ORDER && order.side === "BUY") {
          balance = new Decimal(balance)
            .sub(order.investedAmount);
          dayData.gains = new Decimal(dayData.gains).sub(order.investedAmount)
            .toFixed(Constants.DECIMAL);
        }
        dayData.liquidity = new Decimal(balance)
          .toFixed(Constants.DECIMAL);
        dayData.events.push({
          portfolioId: order.portfolioId,
          type: order.type,
          isin: order.isin,
          side: order.side,
          amount: order.investedAmount,
        });
        /* // Ajouter ici le traitement réel de la commande.
        // Exemple :
        // dayData.events.push(order);
         */
      }
    }

    // Garantir l'ordre chronologique des jours dans chaque mois.
    for (const monthData of monthsData) {
      monthData.sort((a, b) => a.day - b.day);
    }
  }

  // HERE
  const test = completeYear(monthsData, year);

  logger.debug("Snapshot monthsData=[%s]", JSON.stringify(monthsData));

  return {
    header,
    monthsData: test,
  };
};

module.exports = snapshotSrv;
