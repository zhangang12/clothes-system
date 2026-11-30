const format = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });

export const contractMoney = (value: number | string) => format.format(Number(value));
export const moneyUnits = (value: number | string) => Math.round(Number(value) * 10000);
