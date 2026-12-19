/* Words for the counselor's Add a student dialog (src/app/billing/AddStudentDialog.tsx).
   No imports, so specs can load it in node.

   emailHelp (#139) sits under "Student email (optional)". Every claim must trace
   to the code:
   - Quad sends the student no email: createCounselorInvite only stores the row;
     the counselor shares the link themselves ("Send this to your student").
   - If Label is blank, the address names the invite under Pending invites
     (AddStudentDialog renders `label || student_email`).
   It must not mention pre-fill, sign-up or roster search: none of those use
   this address. The copywriter sets the final words. */
export const ADD_STUDENT_COPY = {
  emailHelp: "Quad won't email them. If you leave Label blank, this names the invite below.",
} as const
