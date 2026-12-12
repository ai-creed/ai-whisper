import { pages } from "./pages.js";

// Today every Download link is a placeholder.
export function render(lang) {
	const page = pages[lang];
	return [
		`<header><a class="download" href="#">${page.cta}</a></header>`,
		`<main><h1>${page.title}</h1><a class="download" href="#">${page.cta}</a></main>`,
		`<footer><a class="download" href="#">${page.cta}</a></footer>`,
	].join("\n");
}
