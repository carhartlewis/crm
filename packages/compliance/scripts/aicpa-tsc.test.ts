import { describe, expect, test } from "bun:test";
import { convertTsc } from "./aicpa-tsc.ts";

/**
 * A few pages of the document as `pdftotext -layout` prints them, with each trap it holds. A word
 * hyphenated at a line end keeps its hyphen only when the document writes it so inside a line
 * ("third-party" below).
 */
const PAGES = `
Trust Services Criteria
              TSP      TRUST SERVICES CRITERIA AND POINTS OF FOCUS
              Ref. #
                       CONTROL ENVIRONMENT
              CC1.1    COSO Principle 1: The entity demonstrates a commitment to integrity and ethical values.


                       The following points of focus highlight important characteristics relating to this criterion:


                       Points of focus specified in the COSO framework:

fn 13
      When a practitioner provides information systems design, implementation, or integration services.

                                                                Page 14
TSP      TRUST SERVICES CRITERIA AND POINTS OF FOCUS
Ref. #

                      •   Sets the Tone at the Top — The board of directors and management, at all levels,
                          demonstrate the importance of integ-
                          rity and ethical values.


                      •   Operates Independently fn 15 — The board of directors has members who are
                          independent from management and objective in decision mak-




                                                  Page 15
TSP      TRUST SERVICES CRITERIA AND POINTS OF FOCUS
Ref. #
                          ing.


                      •   Considers Different Evaluations
                          — Evaluations may include first- and second-line monitoring and third-
                          party assessments.



         Logical and Physical Access Controls
CC6.5    The entity discontinues logical and physical protections over physical assets only after the ability to
         read or recover data and software from those assets has been diminished.


         The following points of focus highlight important characteristics relating to this criterion:


                      •   Removes Data and Software for Disposal — Procedures are in place to remove data
                          and software from physical and third-party assets.



P1.0     Privacy Criteria Related to Notice and Communication of Objectives Related to Privacy
P1.1     The entity provides notice to data subjects about its privacy practices.


         The following points of focus, which apply only to an engagement using the trust services crite-
         ria for privacy, highlight important characteristics relating to this criterion:



                      •    Communicates to Data Subjects [C] — Notice is provided to data subjects regard-
                           ing the following:

                               — Purpose for collecting personal information

                               — Methods of collection (for example, use of cookies or other tracking tech-
                                    niques)
                               If personal information is collected from other sources, they are described.


Appendix A — Glossary
`;

describe("convertTsc", () => {
  const criteria = new Map(convertTsc(PAGES).map((entry) => [entry.id, entry]));

  test("keys every criterion and point of focus by its FDE #", () => {
    expect([...criteria.keys()]).toEqual([
      "CC1.1",
      "CC1.1-POF1",
      "CC1.1-POF2",
      "CC1.1-POF3",
      "CC6.5",
      "CC6.5-POF1",
      "CC6.5-POF2",
      "P1.0",
      "P1.1",
      "P1.1-POF1",
    ]);
  });

  test("names a COSO criterion by its principle and others by their section or series", () => {
    expect(criteria.get("CC1.1")).toEqual({
      id: "CC1.1",
      name: "COSO Principle 1",
      text: "The entity demonstrates a commitment to integrity and ethical values.",
    });
    expect(criteria.get("CC6.5")?.name).toBe("Logical and Physical Access Controls");
    expect(criteria.get("P1.1")?.name).toBe(
      "Privacy Criteria Related to Notice and Communication of Objectives Related to Privacy",
    );
  });

  test("joins wrapped words, keeps real hyphens, and skips page breaks and footnotes", () => {
    expect(criteria.get("CC1.1-POF1")?.text).toBe(
      "The board of directors and management, at all levels, demonstrate the importance of integrity and ethical values.",
    );
    expect(criteria.get("CC1.1-POF2")).toEqual({
      id: "CC1.1-POF2",
      name: "Operates Independently",
      text: "The board of directors has members who are independent from management and objective in decision making.",
    });
    expect(criteria.get("CC1.1-POF3")).toEqual({
      id: "CC1.1-POF3",
      name: "Considers Different Evaluations",
      text: "Evaluations may include first- and second-line monitoring and third-party assessments.",
    });
  });

  test("CC6.5 keeps STRM's 2017 numbering: its one 2022 point is POF2, and POF1 is the same", () => {
    const point = criteria.get("CC6.5-POF2");

    expect(point?.name).toBe("Removes Data and Software for Disposal");
    expect(criteria.get("CC6.5-POF1")).toEqual({
      id: "CC6.5-POF1",
      name: point?.name ?? "",
      text: point?.text ?? "",
    });
  });

  test("keeps a point's privacy marks in its name, and its list items in order", () => {
    expect(criteria.get("P1.1-POF1")).toEqual({
      id: "P1.1-POF1",
      name: "Communicates to Data Subjects [C]",
      text: [
        "Notice is provided to data subjects regarding the following:",
        "- Purpose for collecting personal information",
        "- Methods of collection (for example, use of cookies or other tracking techniques)",
        "If personal information is collected from other sources, they are described.",
      ].join("\n"),
    });
  });
});
