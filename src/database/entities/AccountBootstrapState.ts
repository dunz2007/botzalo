import { Entity, PrimaryColumn, Column } from "typeorm";

// Dấu mốc lưu cùng database, không phụ thuộc tên của tài khoản mẫu.
// Vẫn tồn tại khi người quản trị chủ động xóa toàn bộ tài khoản.
@Entity("account_bootstrap_state")
export class AccountBootstrapState {
  @PrimaryColumn({ type: "text" })
  key: string;

  @Column({ type: "datetime" })
  completedAt: Date;
}
