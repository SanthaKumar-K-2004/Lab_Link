import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

function readSrc(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, "../../", relPath), "utf8");
}

describe("Auth Confirmation, Role IDs, Settings, and Branding Regression Suite", () => {
  describe("1. Role-Specific Identifiers in User Management", () => {
    it("EditUserDialog renders Register No. for students and Staff ID only for non-students", () => {
      const src = readSrc("src/components/users/EditUserDialog.tsx");
      expect(src).toContain('const cleanStaffId = normalizedRole === "student" ? null');
      expect(src).toContain('const cleanRegisterNumber = normalizedRole === "student" ? registerNumber.trim() || null : null');
      expect(src).toContain("{isStudent ? (");
      expect(src).toContain('if (departmentId && departmentId !== "none")');
      expect(src).toContain('setDepartmentId("none")');
      expect(src).toContain("?confirmed=true&email=");
    });

    it("Users page displays role-appropriate ID in table and uses confirmed=true", () => {
      const src = readSrc("src/pages/Users.tsx");
      expect(src).toContain('user.role === "student"');
      expect(src).toContain("user.register_number");
      expect(src).toContain("user.staff_id");
      expect(src).toContain("?confirmed=true&email=");
      expect(src).toContain("newUser.password.length < 8");
    });
  });

  describe("2. Auth Flow Security, Confirmation Link, and Recovery", () => {
    it("Auth removes plaintext password credentials email and unsafe client role upsert", () => {
      const src = readSrc("src/pages/Auth.tsx");
      expect(src).not.toContain('type: "credentials"');
      expect(src).not.toContain('.from("user_roles")');
      expect(src).toContain("handleCheckLinkConfirmation");
      expect(src).toContain("PASSWORD_RECOVERY");
      expect(src).toContain('"reset_password"');
      expect(src).toContain("sync_my_email_verification");
      expect(src).toContain("subscribeSync");
      expect(src).toContain("SMART DIGITAL LAB");
      expect(src).toContain("INVENTORY MANAGEMENT SYSTEM");
    });

    it("ProtectedRoute blocks explicitly deactivated accounts (is_active === false)", () => {
      const src = readSrc("src/components/auth/ProtectedRoute.tsx");
      expect(src).toContain("profileData.is_active === false");
      expect(src).toContain("supabase.auth.signOut()");
    });
  });

  describe("3. Sidebar & Role-Based Settings Consistency", () => {
    it("Sidebar includes Settings link for admin, staff, student, and technician", () => {
      const src = readSrc("src/components/layout/Sidebar.tsx");
      const matches = src.match(/href:\s*"\/settings"/g) || [];
      expect(matches.length).toBeGreaterThanOrEqual(4);
    });

    it("Settings supports role-based ID fields, college_name, independent password loading, and refreshProfile", () => {
      const src = readSrc("src/pages/Settings.tsx");
      expect(src).toContain("isChangingPassword");
      expect(src).toContain("refreshProfile");
      expect(src).toContain("college_name");
      expect(src).toContain('userRole === "student"');
      expect(src).toContain("register_number");
      expect(src).toContain("staff_id");
      expect(src).not.toContain("<Camera");
    });
  });

  describe("4. Branding & Item Pages Quality Checks", () => {
    it("Index and index.html use SMART DIGITAL LAB INVENTORY MANAGEMENT SYSTEM with no dead # links and GradientASCII hero background", () => {
      const indexTsx = readSrc("src/pages/Index.tsx");
      const indexHtml = readSrc("index.html");
      const gradientAscii = readSrc("src/components/landing/GradientASCII.tsx");
      expect(indexTsx).toContain("SMART DIGITAL LAB");
      expect(indexTsx).toContain("INVENTORY MANAGEMENT");
      expect(indexTsx).not.toContain('href="#"');
      expect(indexTsx).toContain("<GradientASCII");
      expect(indexTsx).toContain('shape="horizon"');
      expect(indexTsx).toContain('"#1e3fd8"');
      expect(gradientAscii).toContain("cellSize = 18");
      expect(gradientAscii).toContain("density = 0.8");
      expect(indexHtml).toContain("SMART DIGITAL LAB INVENTORY MANAGEMENT SYSTEM");
    });

    it("ItemDetail and Items have no placeholder messages or dead menu items", () => {
      const itemDetail = readSrc("src/pages/ItemDetail.tsx");
      const items = readSrc("src/pages/Items.tsx");
      const catalog = readSrc("src/pages/PublicCatalog.tsx");
      const publicItem = readSrc("src/pages/PublicItemDetail.tsx");

      expect(itemDetail).not.toContain("coming soon");
      expect(itemDetail).toContain('jumpToTab("maintenance")');
      expect(itemDetail).toContain('jumpToTab("history")');
      expect(items).toContain("QRCodeMod.default.toDataURL");
      expect(catalog).not.toContain("2025 LabLink");
      expect(publicItem).not.toContain("2025 LabLink");
    });
  });
});
