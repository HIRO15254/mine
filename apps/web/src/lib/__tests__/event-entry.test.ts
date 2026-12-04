import { describe, expect, it } from "vitest";

import { makeProject } from "../../__tests__/task-fixtures";
import { readEventEntry } from "../event-entry";

const today = "2026-11-10";
const projects = [
	makeProject({ id: "lab", name: "研究" }),
	makeProject({ id: "side", name: "Side project" }),
];
const read = (text: string) => readEventEntry(text, { projects, today });

describe("readEventEntry", () => {
	it("reads the day, a time range and the project out of the title", () => {
		expect(read("ゼミ 明日 10:00-11:30 #研究").entry).toEqual({
			day: "2026-11-11",
			endTime: "11:30",
			projectId: "lab",
			startTime: "10:00",
			title: "ゼミ",
		});
	});

	it("reads times written in Japanese", () => {
		expect(read("歯医者 15時半").entry).toMatchObject({
			startTime: "15:30",
			title: "歯医者",
		});
		expect(read("会議 9時〜10時15分").entry).toMatchObject({
			endTime: "10:15",
			startTime: "09:00",
		});
		expect(read("会議 14-15時").entry).toMatchObject({
			endTime: "15:00",
			startTime: "14:00",
		});
		expect(read("夜勤 22:00-24:00").entry).toMatchObject({
			endTime: "00:00",
			startTime: "22:00",
		});
	});

	it("keeps what is not shorthand in the title", () => {
		expect(read("第3回 25:00 #なし 3-4 p1 @外").entry).toEqual({
			title: "第3回 25:00 #なし 3-4 p1 @外",
		});
	});

	it("reads a project name with spaces, and says where each token stands", () => {
		const { entry, tokens } = read("今日 打ち合わせ #Side project");
		expect(entry).toMatchObject({
			day: today,
			projectId: "side",
			title: "打ち合わせ",
		});
		expect(tokens).toEqual([
			{ end: 2, kind: "date", projectId: undefined, start: 0 },
			{ end: 22, kind: "project", projectId: "side", start: 9 },
		]);
	});
});
