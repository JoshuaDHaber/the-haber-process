import { BASE } from "./env";

/** Where the About page and the front page's intro card send people: the code, and how to reach the person who wrote it. */
export const REPO_URL = "https://github.com/JoshuaDHaber/the-haber-process";
export const CONTACT_EMAIL = "me@jdhaber.com";
/** Optional profile links, shown on the About page when set. */
export const LINKEDIN_URL: string | null = "https://www.linkedin.com/in/joshua-haber/";
/** The web version of the résumé (no phone number or ZIP), served from pwa/resume.pdf. */
export const RESUME_URL: string | null = `${BASE}resume.pdf`;
/** The file name a download of the résumé is saved under, so it isn't just "resume.pdf". */
export const RESUME_FILENAME = "Joshua Haber - Resume.pdf";

/** The front page's intro card, until the visitor hides it (remembered in this browser). */
export const INTRO_KEY = "intro-hidden";
