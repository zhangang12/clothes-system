import { Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('quote_user_hidden')
@Index('idx_quote_hidden_user', ['company_id','user_id'])
export class QuoteUserHidden {
  @PrimaryColumn({type:'bigint'}) quote_id: number;
  @PrimaryColumn({type:'bigint'}) company_id: number;
  @PrimaryColumn({type:'bigint'}) user_id: number;
}
