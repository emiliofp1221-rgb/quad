/* Words for the counselor's Add a student dialog (src/app/billing/AddStudentDialog.tsx).
   No imports, so specs can load it in node.

   emailHelp (#139) sits under "Student email (optional)". Every claim must trace
   to the code:
   - Quad sends the student no email: createCounselorInvite only stores the row;
     the counselor shares the link themselves ("Send this to your student").
   - If Label is blank, the address shows under Pending invites
     (AddStudentDialog renders `label || student_email`).
   It must not mention pre-fill, sign-up or roster search: none of those use
   this address. Final words set by the copywriter (review #911); curly
   apostrophe (U+2019) per the voice rule. */
export const ADD_STUDENT_COPY = {
  emailHelp: "Quad won’t email your student. If you leave Label blank, this address shows under Pending invites.",
} as const
