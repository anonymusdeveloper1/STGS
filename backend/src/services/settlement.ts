export function calculateSettlement(advanceAmount: number, verifiedExpenseAmount: number) {
  if (verifiedExpenseAmount > advanceAmount) {
    return {
      type: "REIMBURSEMENT" as const,
      amount: verifiedExpenseAmount - advanceAmount,
    };
  }

  if (advanceAmount > verifiedExpenseAmount) {
    return {
      type: "REPAYMENT" as const,
      amount: advanceAmount - verifiedExpenseAmount,
    };
  }

  return {
    type: "NONE" as const,
    amount: 0,
  };
}
