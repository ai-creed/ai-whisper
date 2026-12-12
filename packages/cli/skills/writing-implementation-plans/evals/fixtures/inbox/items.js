// The inbox shows items from two sources. Each source numbers its own
// items starting at 1, so mail item 7 and chat item 7 are different items.
export function fetchMail() {
	return [
		{ id: 7, subject: "Invoice overdue" },
		{ id: 8, subject: "Contract draft" },
	];
}

export function fetchChat() {
	return [
		{ id: 7, text: "Can you call the supplier?" },
		{ id: 9, text: "Standup moved to 10" },
	];
}
