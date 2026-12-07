export declare const REVIEWED_LESSON_SHA256: string;
export declare const LESSON_BRIDGE_PROTOCOL: "studyc.openmaic.lesson.v1";
/** Returns an adapted copy; reviewedSha256 must come from the server-verified release manifest. */
export declare function buildStudyCLessonHtml(html: string, identity: { sessionId: string; nonce: string; reviewedSha256?: string }): string;
